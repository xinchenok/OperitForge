"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const plugin = require("./main.js");
let provider;
global.ToolPkg = {registerAiProvider(definition) { provider = definition; }};
assert.equal(plugin.registerToolPkg(), true);
const event = {eventPayload:{config:{modelId:"group/work"}, chatHistory:[
  {kind:"SYSTEM",content:"简洁回答"}, {kind:"USER",content:"你好"},
  {kind:"ASSISTANT",content:"好"}, {kind:"USER",content:"再见"}
], modelParameters:[{name:"temperature",value:0},{name:"model",value:"bad"}]}};
const call = name => provider[name].function(event);
const mock = http => {global.Tools = {Net:{http}};};
test("导出四个供应商回调",()=>{
  for (const k of ["listModels","testConnection","calculateInputTokens","sendMessage"])
    assert.equal(provider[k].function,plugin[k]);
  assert.ok(call("calculateInputTokens").tokens > 10);
});
test("模型去重，保留路由组 ID",async()=>{
  mock(async o=>{
    assert.equal(o.url,"http://127.0.0.1:3425/v1/models");
    assert.equal(o.headers.Authorization,"Bearer magpie");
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
