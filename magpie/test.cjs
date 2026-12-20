"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const plugin = require("./main.js");
let provider;
const entries=[];
const hooks={};
global.ToolPkg = {registerAiProvider(definition) { provider = definition; },
  registerAppLifecycleHook(r){hooks[r.event]=r.function},
  registerUiRoute(r){assert.equal(r.screen,plugin.control)},registerNavigationEntry(n){entries.push(n.surface)},
  registerCoreCommand(c){assert.equal(c.function,plugin.command)}};
assert.equal(plugin.registerToolPkg(), true);
const event = {eventPayload:{config:{modelId:"group/work"}, chatHistory:[
  {kind:"SYSTEM",content:"简洁回答"}, {kind:"USER",content:"你好"},
  {kind:"ASSISTANT",content:"好"}, {kind:"USER",content:"再见"}
], modelParameters:[{name:"temperature",value:0},{name:"model",value:"bad"}]}};
const call = name => provider[name].function(event);
const mock = http => {global.Tools = {Net:{http}};};
test("当前窗口优先于可升级上限，输出、名称、推理和倍率同步",async()=>{
  mock(async()=>({statusCode:200,content:JSON.stringify({data:[
    {id:"a",display_name:"A",context_window:1000000,max_context_window:2000000,max_output_tokens:"64000",
      supported_reasoning_levels:[{effort:"none"},{effort:"high"}],rate:0.5},
    {id:"group/b",context_length:"1M",capabilities:{max_output_tokens:"32K"},free:true},
    {id:"c",context_window:-1,max_output_tokens:0}
  ]})}));
  const {models:[a,b,c]}=await call("listModels");
  assert.deepEqual([a.name,a.contextTokens,a.outputTokens,a.efforts,a.canDisableThinking,a.creditRate],["A",1000000,64000,["high"],true,0.5]);
  assert.deepEqual([b.contextTokens,b.outputTokens,b.creditRate],[1000000,32000,0]);
  assert.ok(!("contextTokens" in c) && !("outputTokens" in c));
});
test("只发送 OP 已启用的模型参数，保留零值",async()=>{
  let body;
  mock(async o=>{body=JSON.parse(o.body);return {statusCode:200,content:'{"choices":[{"message":{"content":"ok"}}]}'}});
  await plugin.sendMessage({eventPayload:{...event.eventPayload,modelParameters:[
    {apiName:"temperature",currentValue:0,isEnabled:true},{apiName:"max_output_tokens",currentValue:8192,isEnabled:true},
    {apiName:"top_p",currentValue:0.8,isEnabled:false},{apiName:"stop",currentValue:["END"],isEnabled:true}
  ]}});
  assert.deepEqual([body.temperature,body.max_tokens,body.top_p,body.stop],[0,8192,undefined,["END"]]);
});
test("网关缺少已添加的模型时不执行全量同步",async()=>{
  const calls=[];
  global.Tools={SoftwareSettings:{exec:async a=>{
    calls.push(a[1]);
    if(a[1]==="provider-list")return {providers:[{id:"p",providerTypeId:providerType(),endpoint:provider.defaultEndpoint}]};
    if(a[1]==="provider-show")return {models:[{id:"keep"}]};
    return [{modelId:"other"}];
  }}};
  function providerType(){return "toolpkg:io.github.xinchenok.magpie:magpie"}
  await assert.rejects(plugin.command({eventPayload:{args:["sync"]}}),/keep/);
  assert.ok(!calls.includes("provider-model-sync"));
});
test("原生模型设置默认免密，已有密钥配置继续可选",()=>{
  assert.deepEqual(provider.authMethods.map(m=>[m.id,m.kind]),[["local","none"],["key","api_key"]]);
});
test("导出四个供应商回调",async()=>{
  for (const k of ["listModels","testConnection","calculateInputTokens","sendMessage"])
    assert.equal(provider[k].function,plugin[k]);
  mock(async()=>{throw new Error("offline")});
  assert.ok((await call("calculateInputTokens")).tokens > 10);
});
test("模型去重，保留路由组 ID",async()=>{
  mock(async o=>{
    assert.equal(o.url,"http://127.0.0.1:3425/v1/models");
    assert.equal(o.headers.Authorization,undefined);
    return {statusCode:200,content:JSON.stringify({data:[null,{}, {id:"a"}, {id:"a"}, {id:"group/work"}]})};
  });
  assert.deepEqual((await call("listModels")).models.map(x=>x.id),["a","group/work"]);
  assert.equal((await call("testConnection")).success,true);
});
test("代理路径、密钥、上下文、参数及用量",async()=>{
  Object.assign(event.eventPayload.config,{apiEndpoint:"https://example.org/proxy/v1/chat/completions/",apiKey:"test-key"});
  mock(async o=>{
    assert.equal(o.url,"https://example.org/proxy/v1/chat/completions");
    assert.equal(o.headers.Authorization,"Bearer test-key");
    const b = JSON.parse(o.body);
    assert.equal(b.temperature,0);
    assert.equal(b.model,"group/work");
    assert.deepEqual(b.messages.map(x=>x.role),["system","user","assistant","user"]);
    return {statusCode:200,content:JSON.stringify({choices:[{message:{content:[{text:"再"},{text:"见"}]}}],
      usage:{prompt_tokens:12,completion_tokens:2,prompt_tokens_details:{cached_tokens:4}}})};
  });
  assert.deepEqual(await call("sendMessage"),{text:"再见",usage:{input:12,output:2,cachedInput:4}});
});
test("错误信息不回显请求密钥和响应原文",async()=>{
  for (const statusCode of [401,403,404,429,500,502,503,200]) {
    mock(async()=>({statusCode,content:"test-key"}));
    const r = await call("testConnection");
    assert.equal(r.success,false);
    assert.ok(!r.error.includes("test-key"));
  }
});
test("拒绝无效地址和空响应",async()=>{
  event.eventPayload.config.apiEndpoint="file:///tmp";
  await assert.rejects(call("sendMessage"),/地址/);
  event.eventPayload.config.apiEndpoint="http://localhost:3425";
  mock(async()=>({statusCode:200,content:'{"choices":[]}'}));
  await assert.rejects(call("sendMessage"),/文本/);
});

test("空间请求在目标节点执行，离线时不回退至本机",async()=>{
  let localCalls=0;
  global.Tools={SoftwareSettings:{exec:async()=>({currentDeviceId:"me",devices:[{deviceId:"core-office",online:true}]})},Net:{http(){localCalls++}},device(node){
    assert.equal(node,"core-office");
    return {Net:{http:async o=>{
      assert.equal(o.url,"http://127.0.0.1:3425/v1/models");
      assert.equal(o.headers.Authorization,undefined);
      assert.equal(o.follow_redirects,false);
      return {statusCode:200,content:'{"data":[{"id":"group/work"}]}'};
    }}};
  }};
  const e={eventPayload:{config:{apiEndpoint:"http://127.0.0.1:3425/operit-device/core-office/v1"}}};
  assert.equal((await plugin.listModels(e)).models[0].id,"group/work");
  Tools.device=()=>{throw new Error("offline")};
  await assert.rejects(plugin.listModels(e),/空间设备/);
  assert.equal(localCalls,0);
});
test("外部免密、伪装本机地址和远程明文连接在发送前被拒绝",async()=>{
  let sent=0;
  global.Tools={Net:{http(){sent++;}}};
  for (const [apiEndpoint,apiKey] of [
    ["https://example.org",""],["https://example.org","magpie"],
    ["http://127.0.0.1.example.org:3425",""],["http://127.0.0.1:3425@host","secret"],
    ["http://192.168.1.2:3425","secret"],["http://localhost:3430",""],
    ["http://127.0.0.1:3425/operit-device/../v1",""],["http://127.0.0.1:3425/other",""],
    ["https://example.org","test\r\nmalformed"]
  ]) {
    const e={eventPayload:{...event.eventPayload,config:{apiEndpoint,apiKey,modelId:"demo"}}};
    await assert.rejects(plugin.sendMessage(e),/地址|HTTPS|密钥|设备/);
  }
  assert.equal(sent,0);
});
test("跨设备不发送个人密钥，离线、已移除及本机节点均不转发",async()=>{
  let sent=0;
  const config={apiEndpoint:"http://127.0.0.1:3425/operit-device/peer/v1",apiKey:"private"};
  const graph={currentDeviceId:"local",devices:[{deviceId:"peer",online:true}]};
  global.Tools={SoftwareSettings:{exec:async()=>graph},device(){sent++;},Net:{http(){sent++}}};
  const run=()=>plugin.listModels({eventPayload:{config}});
  await assert.rejects(run(),/密钥/);
  config.apiKey="";
  graph.devices[0].online=false;
  await assert.rejects(run(),/离线/);
  graph.devices[0].online=true;graph.currentDeviceId="peer";
  await assert.rejects(run(),/空间/);
  graph.devices=[];
  await assert.rejects(run(),/空间/);
  assert.equal(sent,0);
});
test("控制面板发现设备，创建供应商，切换模型，复用管理终端",async()=>{
  assert.deepEqual(entries,["toolbox","main_sidebar_plugins"]);
  const calls=[],state={},refs={};
  const ctx={useState(k,v){if(!(k in state))state[k]=v;return [state[k],x=>state[k]=x]},
    useRef(k,v){return refs[k]||={current:v}},
    UI:new Proxy({},{get(_,kind){return (props,children=[])=>({kind,props,children})}})};
  function nodes(n){return [n,...n.children.flatMap(nodes)]}
  function button(label){return nodes(plugin.control(ctx)).find(n=>n.props.text===label).props.onClick}
  const net={http:async()=>({statusCode:200,content:'{"data":[{"id":"group/work"}]}'})};
  ToolPkg.getLocalDataDir=()=>"/test";
  global.Tools={Files:{exists:async p=>({exists:p.endsWith("ownedWeb.json")}),read:async()=>({content:'"test"'})},
    Net:net,device:()=>({Net:net}),SoftwareSettings:{async exec(args){
    calls.push(args);
    if(args[0]==="link")return JSON.stringify({currentDeviceId:"a",devices:[{deviceId:"a"},{deviceId:"b",deviceName:"书房电脑",online:true}]});
    if(args[0]==="terminal")return JSON.stringify([{sessionName:"Operit Magpie Web_profile_builtin_0",sessionId:"test",commandRunning:true}]);
    if(args[1]==="provider-list")return "Providers: 0";
    if(args[1]==="provider-create")return "Created provider mock-provider";
    return "ok";
  }},System:{terminal:{screen:async()=>({commandRunning:true,content:"http://127.0.0.1:3430/?k=12345678901234567890\n  the link carries a key"})}}};
  await plugin.control(ctx).props.onLoad();
  await button("空间 · 书房电脑 · b")();
  await button("设为聊天模型")();
  assert.deepEqual(calls.find(a=>a[1]==="use"),["model","use","mock-provider","group/work"]);
  assert.equal(calls.find(a=>a[1]==="provider-create")[4],"http://127.0.0.1:3425/operit-device/b/v1");
  assert.deepEqual(calls.find(a=>a[1]==="provider-create").slice(-2),["--auth-method","local"]);
  assert.ok(!calls.some(a=>a[1]==="provider-set-key"));
  await button("本机")();
  await button("打开 Magpie 控制台")();
  assert.equal(nodes(plugin.control(ctx)).find(n=>n.kind==="WebView").props.url,"http://127.0.0.1:3430/?k=12345678901234567890");
  button("返回模型与设备")();
  assert.equal(state.web,"");
  await button("账户")();
  assert.ok(button("使用统计"));
  await button("设备")();
  assert.ok(button("连接诊断"));
  await button("服务")();
  assert.ok(button("重启"));
  await button("模型")();
  assert.ok(button("刷新参数"));
});

test("安卓安装区分 Termux 和 Linux，校验失败时禁止启动",async()=>{
  const vm=require("node:vm"),fs=require("node:fs");
  const t={info:async()=>({platform:"android",terminal:"termux"})};
  const env={exports:{},Tools:{System:{terminal:t}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/main.js","utf8"),env);
  assert.match(env.mobileInstaller("termux"),/magpie-cli-android-arm64/);
  assert.match(env.mobileInstaller("proot"),/magpie-cli-linux-arm64/);
  assert.throws(()=>env.mobileInstaller("android-system"),/PRoot/);
  t.run=async r=>({exitCode:r.command.includes("sha256sum")?46:47});
  await assert.rejects(env.installAndroid(()=>{}),/SHA-256/);
  t.info=async()=>({platform:"android",terminal:"proot",defaultProfileId:"ubuntu"});
  t.run=async r=>{
    assert.equal(r.profileId,"ubuntu");
    if(!r.command.includes("sha256sum"))return {exitCode:47};
    assert.match(r.command,/magpie-cli-linux-arm64/);
    assert.match(r.command,/&& exec "\$HOME\/\.local\/share\/operit-magpie\/bin\/magpie" web --addr 127.0.0.1:0/);
    return {timedOut:true,sessionId:"setup"};
  };
  t.wait=async id=>{assert.equal(id,"setup");return {timedOut:true,output:"MAGPIE_READY\nhttp://127.0.0.1:41832/?k=12345678901234567890"}};
  t.screen=async()=>({commandRunning:true,content:""});
  assert.match(await env.installAndroid(()=>{}),/^http:\/\/127\.0\.0\.1:41832/);
  t.wait=async()=>({exitCode:127,output:"MAGPIE_READY\nbash: magpie: command not found\nhttp://localhost/?k=abcdef"});
  await assert.rejects(env.installAndroid(()=>{}),e=>e.message.includes("127") && e.message.includes("command not found") && !e.message.includes("abcdef"));
});

test("自启开关按设备保存，冷启动、回前台不重复启动，关闭后无操作",async()=>{
  const values=new Map(),runs=[];
  ToolPkg.getLocalDataDir=()=>"/local";
  global.Tools={Files:{exists:async p=>({exists:values.has(p)}),mkdir:async p=>values.set(p,""),
    read:async p=>({content:values.get(p)}),write:async(p,v)=>values.set(p,v)},
    SoftwareSettings:{exec:async()=>JSON.stringify(runs.map(r=>({...r,commandRunning:true})))},
    Net:{http:async()=>{throw new Error("offline")}},System:{terminal:{
      info:async()=>({platform:"android",terminal:"proot",defaultProfileId:"ubuntu"}),
      run:async r=>{runs.push(r);return {timedOut:true}}
    }}};
  const cmd=arg=>plugin.command({eventPayload:{args:["autostart",arg]}});
  await hooks.application_on_create();
  assert.equal(runs.length,0);
  assert.equal((await cmd("on")).json.enabled,true);
  await Promise.all([hooks.application_on_create(),hooks.application_on_foreground()]);
  await hooks.application_on_foreground();
  assert.equal(runs.length,1);
  assert.match(runs[0].command,/serve$/);
  assert.doesNotMatch(runs[0].command,/wget|curl|update/);
  runs.length=0;
  await cmd("off");
  await hooks.application_on_foreground();
  assert.equal(runs.length,0);
});

test("已升级的程序离线打开，不访问发行页，不下载，取最后一个管理链接",async()=>{
  const vm=require("node:vm"),fs=require("node:fs");
  const runs=[];
  let network=0;
  const env={exports:{},Tools:{Net:{http:async()=>{network++;throw Error()}},System:{terminal:{
    info:async()=>({platform:"android",terminal:"proot"}),
    run:async r=>{runs.push(r);return {timedOut:true,sessionId:"web"}},
    screen:async()=>({commandRunning:true,content:"http://127.0.0.1:12345/?k=abcdefghijklmnop\nhttp://127.0.0.1:54321/?k=abcdefghijklmnop"})
  }}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/main.js","utf8"),env);
  assert.match(await env.installAndroid(()=>{}),/:54321\//);
  assert.equal(network,0);
  assert.equal(runs.length,1);
  assert.doesNotMatch(runs[0].command,/curl|wget|sha256sum/);
});

test("首次安装使用最新正式版对应架构和哈希，拒绝不完整元数据",async()=>{
  const vm=require("node:vm"),fs=require("node:fs");
  const asset={name:"magpie-cli-linux-arm64",digest:"sha256:"+"a".repeat(64)};
  const env={exports:{},Tools:{Net:{http:async()=>({statusCode:200,content:JSON.stringify({tag_name:"v0.1.9999",assets:[asset]})})}}};
  vm.runInNewContext(fs.readFileSync(__dirname+"/main.js","utf8"),env);
  const script=env.mobileInstaller("proot",await env.latestRelease("proot"));
  assert.match(script,/v0\.1\.9999\/magpie-cli-linux-arm64/);
  assert.ok(script.includes("hash="+"a".repeat(64)));
  await assert.rejects(env.latestRelease("termux"),/SHA-256/);
});
