const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict"),test=require("node:test");
const src=fs.readFileSync(__dirname+"/main.js","utf8");
function setup(){
  const db=new Map(),files=new Map(),requests=[],commands=[];
  const e={exports:{},console,ToolPkg:{getLocalDataDir:()=>"/data"},Tools:{
    Storage:{objects:{open:async()=>({collection:()=>({
      put:async(k,value)=>{db.set(k,{value,version:"v"});return {version:"v"}},
      get:async k=>db.get(k),remove:async k=>db.delete(k)
    }),close:async()=>{}})}},
    Files:{exists:async path=>({exists:files.has(path),size:3}),mkdir:async()=>{},read:async path=>({content:files.get(path)}),
      write:async(path,s)=>files.set(path,s),readBinary:async path=>{assert.equal(path,"/app/test.png");return {contentBase64:"YWJj"}}},
    Net:{http:async o=>{requests.push(o);return {statusCode:200,content:'{"choices":[{"message":{"content":"ok"}}]}'}}},
    SoftwareSettings:{exec:async args=>{commands.push(args);if(args[0]==="link")return {currentDeviceId:"here",devices:[{deviceId:"other",online:true}]};return "ok"}},
    System:{terminal:{info:async()=>({platform:"android",terminal:"proot"}),hiddenExec:async s=>{commands.push(s);return {exitCode:0,output:"ok"}}}}
  }};
  vm.runInNewContext(src,e);
  return {e,db,files,requests,commands};
}
test("聊天附件只在原会话按宿主确认的文件路径读取一次",async()=>{
 const {e,requests,files}=setup();
 files.set("/app/test.png","abc");
 await e.saveLocal(e.optionPath("chatImages"),true);
 const p={chatId:"a",config:{enableDirectImageProcessing:true,modelId:"img"},chatHistory:[{kind:"USER",content:'描述<link type="image" id="img"></link> <attachment id="/app/test.png" type="image/png">file</attachment>'}]};
 const send=()=>e.sendMessage({eventPayload:p});
 await assert.rejects(send(),/图片引用/);
 await e.captureImages({eventName:"submit_requested",eventPayload:{chatId:"a",attachments:[{filePath:"/app/test.png",mimeType:"image/png",fileSize:3,nodeId:"here"}]}});
 p.chatId="b";await assert.rejects(send(),/图片引用/);
 p.chatId="a";await send();
 assert.equal(JSON.parse(requests[0].body).messages[0].content[1].image_url.url,"data:image/png;base64,YWJj");
 await assert.rejects(send(),/图片引用/);
});
test("备份恢复支持中文、排除凭据和外部地址，拒绝未知格式",async()=>{
 const {e}=setup();
 await e.saveLocal(e.optionPath("aliases"),{node:"家用电脑"});
 await e.saveLocal(e.optionPath("favorites"),["https://example.org/private#abc","http://127.0.0.1:3425/v1#group/work"]);
 await e.saveLocal(e.optionPath("allowService"),true);
 let dump;
 await e.exportSettings({saveFile:async o=>{dump=o.content;return {cancelled:false}}});
 assert.doesNotMatch(dump,/example.org|allowService|secret/i);
 const data=await e.importSettings({openFilePicker:async()=>({files:[{contentBase64:Buffer.from(dump).toString("base64")}]})});
 assert.equal(data.settings.aliases.node,"家用电脑");
 await e.applySettings(data);assert.equal((await e.readOption("favorites",[])).length,1);
 assert.throws(()=>e.normalizeSettings({version:8}),/设置文件/);
});
test("远端服务需要双端开关，停用设备后禁止连接",async()=>{
 const {e}=setup();
 await assert.rejects(e.serviceCommand("stop"),/允许服务/);
 e.Tools.device=()=>({SoftwareSettings:{exec:async args=>args.join(" ")}});
 await assert.rejects(e.remoteService({node:"other"},"restart"),/开启/);
 await e.saveLocal(e.optionPath("remoteControl"),true);
 assert.equal(await e.remoteService({node:"other"},"restart"),"plugin exec magpie service restart");
 await e.saveLocal(e.optionPath("blocked"),["other"]);
 await assert.rejects(e.deviceTools("other"),/停用/);
});
test("批量移除保留当前模型，跳过未添加条目",async()=>{
 const {e}=setup(),deleted=[];
 e.core=async(...args)=>{
  if(args[1]==="provider-list")return {providers:[{id:"p",providerTypeId:"toolpkg:io.github.xinchenok.magpie:magpie",endpoint:"http://127.0.0.1:3425/v1"}]};
  if(args[1]==="provider-show")return {models:[{id:"a"},{id:"b"},{id:"c"}]};
  if(args[1]==="show")return "Model p:a\nProvider: test";
  if(args[1]==="delete")deleted.push(args[3]);
 };
 await e.bulkModels({url:"http://127.0.0.1:3425/v1"},["a","b","x"],true);
 assert.deepEqual(deleted,["b"]);
 await assert.rejects(e.bulkModels({url:"http://127.0.0.1:3425/v1"},["a","b","c"],true),/至少/);
});
test("路由策略只接受支持的名称，拒绝附加命令",async()=>{
 const {e,commands}=setup();
 await assert.rejects(e.setRouting("group/a;cmd","smart"));
 await assert.rejects(e.setRouting("group/a","unknown"));
 await e.setRouting("group/work","rotate");assert.equal(commands.length,1);
 assert.match(commands[0],/group set work routing=rotate$/);
});
test("额度图表区分无上限和过期数据，低额度通知去重",async()=>{
 const {e}=setup(),notices=[];
 e.Tools.System.sendNotification=async m=>notices.push(m);
 const report={data:[{name:"Mock",windows:[{name:"周",remaining:12},{name:"月",unlimited:true},{name:"年",notReadSince:"2026"}]}]};
 e.request=async()=>report;
 assert.equal(e.quotaRows(report)[2].text,"等待更新");
 await e.checkQuota();await e.checkQuota();assert.equal(notices.length,1);
});
test("启动和网络事件遵守自启及手动停止状态",async()=>{
 const {e}=setup();let n=0;e.ensureGateway=async()=>n++;
 const event={eventPayload:{trigger:{topic:"system.boot.completed"}}};
 await e.recoveryHook(event);assert.equal(n,0);
 await e.saveLocal(e.optionPath("boot"),true);await e.recoveryHook(event);assert.equal(n,1);
 await e.setAuto(true);await e.saveLocal(e.optionPath("recover"),true);await e.recoveryHook({});assert.equal(n,2);
 await e.saveLocal(e.optionPath("paused"),true);await e.recoveryHook({});assert.equal(n,2);
});
test("服务端计数与测速结果显示耗时、速度和剩余上下文",async()=>{
 const {e}=setup();
 await e.rememberUsage({config:{providerId:"demo",modelId:"a"}},{usage:{input:1000,output:101}},1100,100);
 const text=e.usageLabel(await e.readOption("usage-demo",null),{id:"a",contextTokens:2000});
 assert.match(text,/首字 100 ms/);assert.match(text,/100 Tokens/);assert.match(text,/剩余 899/);
});
test("远端请求从运行切换到空闲时关闭 Link，不重试",async()=>{
 const {e}=setup();
 let n=0,cancel=0,requests=0,fail;
 e.setTimeout=fn=>setImmediate(fn);e.clearTimeout=clearImmediate;
 e.Tools.Chat={agentStatus:async()=>++n===1?{isProcessing:true}:{isIdle:true}};
 e.Tools.device=()=>({Net:{http:()=>{requests++;return new Promise((resolve,reject)=>fail=reject)}},cancel:()=>{cancel++;fail(Error("stopped"))}});
 await assert.rejects(e.request({apiEndpoint:"http://127.0.0.1:3425/operit-device/other/v1"},"/chat/completions",{model:"a"} ,null,"demo"),/停止接收/);
 assert.equal(cancel,1);assert.equal(requests,1);
});
test("已取消的非流式响应不返回工具",async()=>{
 const {e,db}=setup();
 db.set("cancel:req",{value:true});
 await assert.rejects(e.request({},"/chat/completions",{model:"a"},null,"chat","req"),/停止接收/);
});
test("保留原有终端时拒绝执行卸载清理",async()=>{
 const {e}=setup();
 e.health=async()=>"在线";
 await assert.rejects(e.cleanInstallation(),/先停止/);
});
test("恢复失败后恢复导入前的开关和收藏",async()=>{
 const {e}=setup();
 await e.saveLocal(e.optionPath("favorites"),["one"]);
 const write=e.Tools.Files.write;let once=true;
 e.Tools.Files.write=async(k,v)=>{if(once && k.endsWith("recent.json")){once=false;throw Error("write")}return write(k,v)};
 await assert.rejects(e.applySettings({settings:{favorites:["two"],recent:[]},auto:true}),/write/);
 assert.equal((await e.readOption("favorites"))[0],"one");
});
test("通知和服务钩子均注册到正确事件",()=>{
 const {e}=setup(),regs=[];
 e.ToolPkg=new Proxy({}, {get:(o,k)=>v=>regs.push([k,v])});
 e.exports.registerToolPkg();
 const host=regs.filter(([k])=>k==="registerHostEventHook").map(([,v])=>v.trigger);
 assert.equal(host.length,3);
 assert.ok(host.some(t=>t.topic==="system.network.changed"));
 assert.ok(host.some(t=>t.topic==="system.boot.completed"));
 assert.ok(host.some(t=>t.intervalMs===180000));
});
