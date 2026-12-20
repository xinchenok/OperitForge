const vm=require("node:vm"),fs=require("node:fs"),test=require("node:test"),assert=require("node:assert/strict");
const source=fs.readFileSync(__dirname+"/main.js","utf8");
function harness(){
  const store=new Map(),out=[],calls=[];
  const t={info:async()=>({platform:"android",terminal:"proot",defaultProfileId:"linux"})};
  const env={exports:{},console,Tools:{System:{terminal:t,sleep:async()=>{}},Files:{
    exists:async k=>({exists:store.has(k)}),mkdir:async()=>{},read:async k=>({content:store.get(k)}),
    write:async(k,v)=>store.set(k,v)},Net:{http:async o=>{
      calls.push(o);return {statusCode:200,content:JSON.stringify({choices:[{message:{content:"成功"}}]})}
    }}},ToolPkg:{getLocalDataDir:()=>"/test"},sendIntermediateResult:d=>out.push(d.chunk)};
  vm.runInNewContext(source,env);
  const p={config:{modelId:"mock/demo",enableToolCall:true},chatHistory:[{kind:"USER",content:"你好"}],
    availableTools:[{name:"demo:lookup",description:"查询",parametersStructured:[{name:"a",type:"number",required:true}]}]};
  return {env,t,p,calls,out,store};
}
test("分块跨越 JSON 和 CRLF，思考与正文只发送一次",()=>{
 const {env,out}=harness(),r=env.streamReader();
 const s=[{reasoning_content:"分析"},{content:"结论"}].map(delta=>"data: "+JSON.stringify({choices:[{delta}]})+"\r\n\r\n").join("")+"data: [DONE]\n";
 for(const chunk of s) r.feed({type:"chunk",chunk});
 const value=r.finish("");
 assert.equal(value.choices[0].message.content,"结论");
 assert.equal(out.join(""),"<think>分析</think>\n结论");
});
test("断流与错误事件不能伪装成成功",()=>{
 const {env}=harness();
 for(const body of ['data: {"choices":[]}\n','data: {"error":{}}\ndata: [DONE]\n','data: {bad}\n'])
   assert.throws(()=>env.streamReader().finish(body),/流式响应/);
});
test("原生工具参数片段合并、名称还原和禁用重试",async()=>{
 const {env,p}=harness();
 p.stream=true;
 env.OkHttpClientBuilder=class {
   followRedirects(v){assert.equal(v,false);return this}
   retryOnConnectionFailure(v){assert.equal(v,false);return this}
   readTimeout(){return this}
   build(){return this}
   async streamExecute(o,cb){
     const f=JSON.parse(o.body).tools[0].function;
     assert.equal(f.name,"demo_lookup");assert.equal(f.parameters.properties.a.type,"number");
     for(const fn of [{name:f.name,arguments:'{"a":'},{arguments:'3}'}]){
       const delta={tool_calls:[{index:0,id:"call1",function:fn}]};
       cb({type:"chunk",chunk:"data: "+JSON.stringify({choices:[{delta}]})+"\n"});
     }
     cb({type:"chunk",chunk:"data: [DONE]\n"});return {statusCode:200};
   }
 };
 const result=await env.sendMessage({eventPayload:p});
 assert.equal(result.toolCalls[0].function.name,"demo:lookup");
 assert.equal(result.toolCalls[0].function.arguments,'{"a":3}');
});
test("拒绝未声明工具，按原始类型回放调用和结果",async()=>{
 const {env,p}=harness();
 env.Tools.Net.http=async()=>({statusCode:200,content:'{"choices":[{"message":{"tool_calls":[{"id":"test","function":{"name":"other"}}]}}]}'});
 await assert.rejects(env.sendMessage({eventPayload:p}),/未注册/);
 const msgs=env.history([{parts:[{kind:"tool_call",toolName:"demo:lookup",toolCallId:"id",arguments:{values:{a:{kind:"number",number:0}}}}]},
   {parts:[{kind:"tool_result",toolCallId:"id",content:"ok"}]}],p,env.toolDefinitions(p));
 assert.equal(msgs[0].tool_calls[0].function.arguments,'{"a":0}');
 assert.equal(msgs[1].tool_call_id,"id");
});
test("直接选图并向选定模型发送图片，取消不会发请求",async()=>{
 const {env,calls}=harness();
 const ctx={openFilePicker:async()=>({files:[{mimeType:"image/png",contentBase64:"YWJj",size:3}]})};
 await env.previewImage(ctx,{url:"http://127.0.0.1:3425/v1"},"vision","什么图");
 const b=JSON.parse(calls[0].body);
 assert.equal(b.messages[0].content[1].image_url.url,"data:image/png;base64,YWJj");
 ctx.openFilePicker=async()=>({cancelled:true});
 await env.previewImage(ctx,{},"vision","");
 assert.equal(calls.length,1);
});
test("网关计数优先，缺失时估算；开关改变推理请求",async()=>{
 const {env,calls,p}=harness();
 for(const enableThinking of [true,false])await env.sendMessage({eventPayload:{...p,enableThinking}});
 assert.deepEqual(calls.map(c=>JSON.parse(c.body).reasoning_effort),["medium",undefined]);
 await env.saveLocal(env.optionPath("gatewayCount"),true);
 env.Tools.Net.http=async o=>({statusCode:200,content:'{"input_tokens":321}'});
 assert.equal((await env.calculateInputTokens({eventPayload:p})).tokens,321);
 env.Tools.Net.http=async()=>{throw Error()};
 assert.ok((await env.calculateInputTokens({eventPayload:p})).tokens>0);
});
test("安卓首次启动超时后返回 47，下载使用动态版本并报告进度",async()=>{
 const {env,t}=harness();let n=0;const notes=[];
 env.latestRelease=async()=>({tag:"v0.1.9999",digests:{"magpie-cli-linux-arm64":"a".repeat(64)},size:200});
 t.run=async o=>{if(++n===2)assert.match(o.command,/v0\.1\.9999/);return {timedOut:true,sessionId:String(n)}};
 t.screen=async()=>({content:n===2?"MAGPIE_BYTES=100":""});
 t.wait=async id=>id==="1"?{exitCode:47}:{timedOut:true,output:"http://127.0.0.1:4567/?k=abcdefghijklmnop"};
 assert.match(await env.installAndroid(s=>notes.push(s)),/4567/);
 assert.ok(notes.some(x=>x.includes("50%")));
});
test("同步时列表突变和移除回执均停止，清理临时状态",async()=>{
 const {env,store}=harness();
 const p={id:"demo",providerTypeId:"toolpkg:io.github.xinchenok.magpie:magpie",endpoint:"http://127.0.0.1:3425/v1"};
 env.Tools.Net.http=async()=>({statusCode:200,content:'{"data":[]}'});
 env.Tools.SoftwareSettings={exec:async a=>{
  if(a[1]==="provider-list")return {providers:[p]};
  if(a[1]==="provider-show")return {models:[{id:"a"}]};
  if(a[1]==="profile-show")return {id:"a"};
  if(a[1]==="provider-model-available-list")return [{modelId:"a"}];
  await assert.rejects(env.listModels({eventPayload:{config:{providerId:"demo"}}}),/发生变化/);
  return {removedCount:1,totalCount:0};
 }};
 await assert.rejects(env.syncModels({url:p.endpoint}),/移除/);
 assert.equal(JSON.parse(store.get("/test/sync-demo.json")).until,0);
});
test("失效服务二次探活后恢复，停止时保留无关终端",async()=>{
 const {env,t}=harness();const closed=[];let runs=0;
 env.Tools.Net.http=async()=>{throw Error()};
 env.Tools.SoftwareSettings={exec:async()=>[{commandRunning:true,sessionName:"Operit Magpie Gateway",sessionId:"own"},{commandRunning:true,sessionName:"other",sessionId:"other"}]};
 t.close=async id=>{closed.push(id);return {closed:true}};
 await env.trackSession("Operit Magpie Gateway",{sessionId:"own",timedOut:true});
 t.run=async()=>{runs++;return {timedOut:true,sessionId:"own"}};
 await env.ensureGateway();assert.equal(runs,1);
 await env.stopManaged();assert.deepEqual(closed,["own","own"]);
});
test("截断、取消、重复和缺少参数的调用整批拒绝",async()=>{
 const {env,p}=harness();
 const tool={id:"call1",function:{name:"demo_lookup",arguments:'{"a":1}'}};
 for(const [reason,batch] of [["length",[tool]],["cancelled",[tool]],["tool_calls",[tool,tool]],
   ["tool_calls",[{...tool,function:{name:"demo_lookup",arguments:"{}"}}]]]){
   env.Tools.Net.http=async()=>({statusCode:200,content:JSON.stringify({choices:[{finish_reason:reason,message:{tool_calls:batch}}]})});
   await assert.rejects(env.sendMessage({eventPayload:p}),/未执行|重复|必填/);
 }
});
test("流式截断保留正文和截断提示，不提交工具",async()=>{
 const {env,p}=harness();
 const r=env.streamReader();
 r.feed({type:"chunk",chunk:'data: {"choices":[{"finish_reason":"length","delta":{"content":"部分","tool_calls":[{"id":"x"}]}}]}\n'});
 env.request=async()=>r.finish("");
 const reply=await env.sendMessage({eventPayload:p});
 assert.equal(reply.text,"部分");assert.match(reply.nonFatalError,/截断/);assert.ok(!reply.toolCalls);
});
test("同一消息中的工具调用和结果均保留",()=>{
 const {env,p}=harness();
 const parts=[{kind:"tool_call",toolCallId:"a",toolName:"demo:lookup",content:'{"a":4}'},{kind:"tool_result",toolCallId:"a",content:"OK"}];
 const turns=env.history([{parts}],p,env.toolDefinitions(p));
 assert.equal(turns.length,2);assert.equal(turns[1].tool_call_id,"a");
});
test("同名终端没有登记 ID 时不会被关停",async()=>{
 const {env,t}=harness();
 env.Tools.SoftwareSettings={exec:async()=>[{commandRunning:true,sessionName:"Operit Magpie Gateway_profile_linux",sessionId:"other"}]};
 t.close=()=>assert.fail();
 await env.trackSession("Operit Magpie Gateway",{sessionId:"mine",timedOut:true});
 assert.equal(await env.stopManaged(),0);
});
test("默认计数不出网，支持百万上下文的千位分隔符",async()=>{
 const {env,p,calls}=harness();
 assert.ok((await env.calculateInputTokens({eventPayload:p})).tokens>0);
 assert.equal(calls.length,0);assert.equal(env.tokens("1,000,000"),1000000);
});
test("并发同步拒绝第二次写入，异常释放锁",async()=>{
 const {env}=harness();let done;
 const a=env.exclusive("models",()=>new Promise(r=>done=r));
 await assert.rejects(env.exclusive("models",()=>{}),/进行/);
 done();await a;
 await assert.rejects(env.exclusive("models",async()=>{throw Error("bad")}));
 assert.equal(await env.exclusive("models",async()=>123),123);
});
test("对话和维护互斥，失败后释放活动记录",async()=>{
 const {env}=harness();
 const values=new Map();
 let n=0;
 const db={get:async key=>values.get(key),put:async(key,value,opts)=>{
   assert.equal(opts.expectedVersion,values.get(key)?.version??null);
   const version=String(++n);values.set(key,{value,version});return {version};
 }};
 env.Tools.Storage={objects:{open:async()=>({collection:()=>db,close:async()=>{}})}};
 await env.useGateway("chat",async()=>{await assert.rejects(env.useGateway("maintenance",async()=>{}),/维护/)});
 await env.useGateway("maintenance",async()=>{await assert.rejects(env.useGateway("chat",async()=>{}),/维护/)});
 await assert.rejects(env.useGateway("chat",async()=>{throw Error("offline")}));
 assert.equal(values.get("activity").value.length,0);
});
test("旧图片引用不阻塞新一轮文本，缺少图片字节时提示选图",async()=>{
 const {env,p}=harness();
 p.chatHistory=[{kind:"USER",content:'<link type="image" id="demo"></link>'}];
 await assert.rejects(env.sendMessage({eventPayload:p}),/图片引用/);
 p.chatHistory.push({kind:"USER",content:"新问题"});
 assert.equal((await env.sendMessage({eventPayload:p})).text,"成功");
});
test("诊断屏蔽邮箱、密钥和管理链接",()=>{
 const {env}=harness();
 const s=env.safeDiagnostic("test@example.org sk-example\nhttp://127.0.0.1:1234/?k=hidden\n网络失败");
 assert.match(s,/网络失败/);assert.doesNotMatch(s,/test@|sk-example|hidden/);
});
test("百万字符本地计数无需网络",async()=>{
 const {env,p,calls}=harness();
 p.chatHistory=[{kind:"USER",content:"文".repeat(1000000)}];p.availableTools=[];
 assert.equal((await env.calculateInputTokens({eventPayload:p})).tokens,1000004);
 assert.equal(calls.length,0);
});
