"use strict";
const pluginVersion = "2.0.0";
const endpoint = "http://127.0.0.1:3425/v1";
const typeId = "toolpkg:io.github.xinchenok.magpie:magpie";
const route = "toolpkg:io.github.xinchenok.magpie:ui:control";
const nodePrefix = "http://127.0.0.1:3425/operit-device/";

function target(apiEndpoint) {
  if (!(apiEndpoint || "").startsWith(nodePrefix)) return "";
  const match = /^([a-zA-Z0-9_:-][a-zA-Z0-9_.:-]*)\/v1\/?$/.exec(apiEndpoint.slice(nodePrefix.length));
  if (!match) throw new Error("设备标识无效，请重新选择空间设备。");
  return match[1];
}

function base(config) {
  let url = (config.apiEndpoint || endpoint).trim().replace(/\/+$/, "");
  if (/[\x00-\x20\x7f\\]/.test(url) || !/^https?:\/\/(?:[a-z0-9._-]+|\[[a-f0-9:]+\])(?::\d{1,5})?(?:\/[^?#]*)?$/i.test(url))
    throw new Error("请填写 Magpie 的 HTTP 或 HTTPS 服务地址，不含查询参数。");
  url = url.replace(/\/(chat\/completions|models)$/i, "");
  url=url.replace(/^http:\/\/localhost(?=[:/]|$)/i,"http://127.0.0.1");
  return /\/v1$/i.test(url) ? url : url + "/v1";
}

async function deviceTools(id,timeoutMs=15000) {
  if((await readOption("blocked",[])||[]).includes(id)) throw new Error("此设备已在本机停用。");
  const peer=(await devices()).find(d=>d.node===id && id);
  if (!peer || !peer.online) throw new Error("空间设备已离线或不在当前空间，请重新选择。");
  try {return Tools.device(id,{timeoutMs});}
  catch (_) {throw new Error("空间设备无法连接，请检查 Link 和执行权限。");}
}

async function request(config, path, data, progress,chatId,taskId) {
  const node = target(config.apiEndpoint);
  const root = node ? endpoint : base(config);
  const url = root + path;
  const key=(config.apiKey||"").trim();
  const credential=key && key!=="magpie";
  const loopback=/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?\//i.test(root);
  if (!loopback && !/^https:\/\//i.test(root))
    throw new Error("远程直连请使用 HTTPS 和网关密钥，或通过 Operit 空间选择设备。");
  if (!credential && root!==endpoint && root!=="http://[::1]:3425/v1")
    throw new Error("本机免密仅用于默认回环地址。自定义地址请选择网关密钥。");
  if (node && credential) throw new Error("空间设备不会接收本机密钥，请选择本机免密。");
  if (/[\r\n]/.test(key)) throw new Error("网关密钥格式无效。");
  const headers = {Accept:"application/json"};
  if (credential) headers.Authorization="Bearer "+key;
  const options = {url, headers, method:data ? "POST" : "GET", follow_redirects:false, responseType:"text",
    connect_timeout:8,read_timeout:path==="/messages/count_tokens"?10:data?180:15};
  if (data) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  let response;
  const host = node ? await deviceTools(node,data ? 180000 : 15000) : Tools;
  let timer,closed=false,cancelled=false,wasRunning=false;
  async function requested(){
    if(!taskId || !Tools.Storage?.objects)return false;
    return await records(async store=>!!(await store.get("cancel:"+taskId))?.value).catch(()=>false);
  }
  async function watch(){
    if(closed)return;
    try{
      if(await requested()){
        cancelled=true;
        if(node) host.cancel();
        return;
      }
      if(!node || !Tools.Chat?.agentStatus || !host.cancel)return;
      const state=await Tools.Chat.agentStatus(chatId);
      if(closed)return;
      if(state.isProcessing)wasRunning=true;
      else if(wasRunning && state.isIdle){cancelled=true;host.cancel();return;}
    }catch(_){}finally{
      if(!closed && !cancelled)timer=setTimeout(watch,1200);
    }
  }
  if(chatId && path==="/chat/completions" && typeof setTimeout==="function" && (node||Tools.Storage?.objects)) timer=setTimeout(watch,250);
  try {
    if (data && data.stream && !node && typeof OkHttpClientBuilder==="function") {
      const client=new OkHttpClientBuilder().followRedirects(false).retryOnConnectionFailure(false).readTimeout(180000).build();
      const reader=streamReader();
      headers.Accept="text/event-stream";
      response=await client.streamExecute({url,method:"POST",headers,body:options.body,bodyType:"text"},e=>{
        if(cancelled) return;
        if(e.type==="chunk" && e.chunk && progress && /"content"\s*:\s*"[^"]/.test(e.chunk))progress();
        reader.feed(e);
      });
      if(cancelled || await requested()){cancelled=true;throw new Error("已停止接收");}
      if (Number(response.statusCode)===200) return reader.finish(response.content);
    } else {
      response = await host.Net.http(options);
    }
  } catch (error) {
    if (cancelled)throw new Error("已停止接收，未提交后续工具。");
    if (error && /^流式响应/.test(error.message)) throw error;
    if (node) throw new Error("空间设备请求失败，请检查设备在线状态、执行权限及远端 Magpie。");
    throw new Error("无法连接 Magpie。请检查服务、端口和运行 Operit Core 的设备能否访问该地址。");
  } finally {closed=true;if(timer)clearTimeout(timer);}
  if(cancelled || await requested())throw new Error("已停止接收，未提交后续工具。");
  const status = Number(response.statusCode);
  if (!(status >= 200 && status < 300)) {
    const tip = {401:"请检查网关密钥",403:"当前密钥无权访问",404:"请核对接口路径或模型 ID",
      429:"请求受限，请检查路由组额度",502:"上游服务不可用",503:"暂无可用的模型服务"};
    throw new Error("Magpie HTTP " + status + "，" + (tip[status] || "请查看网关日志"));
  }
  let result;
  try { result = JSON.parse(response.content); }
  catch (_) { throw new Error("返回内容不是 JSON，请检查是否误填了管理页面地址。"); }
  if (!result || result.error) throw new Error("Magpie 返回错误，请检查上游配置及日志。");
  return result;
}

function streamReader() {
  let buffer="",seen=false,done=false,thinking=false,usage,reason="",text="",failed=false,finishReason,ended=false;
  const initial=[];
  const calls=new Map();
  function emit(chunk) {
    if (chunk && typeof sendIntermediateResult==="function") sendIntermediateResult({chunk});
  }
  function line(value) {
    if (!value.startsWith("data:")) return;
    const s=value.slice(5).trim();
    if (!s) return;
    seen=true;
    if (s==="[DONE]") {done=true;ended=true;return;}
    if (ended) {failed=true;return;}
    let event;
    try {event=JSON.parse(s);} catch (_) {failed=true;return;}
    if (event.error) {failed=true;return;}
    if (event.usage) usage=event.usage;
    const c=event.choices?.[0];
    if (!c) return;
    if (finishReason && (c.delta?.tool_calls?.length || c.message?.tool_calls?.length)) failed=true;
    if (c.finish_reason) {
      if(finishReason && finishReason!==c.finish_reason) failed=true;
      finishReason=c.finish_reason;done=true;
    }
    const d=c.delta||c.message||{};
    const thought=d.reasoning_content||d.reasoning;
    if (typeof thought==="string" && thought) {
      emit((thinking?"":"<think>")+thought);thinking=true;reason+=thought;
    }
    if (typeof d.content==="string" && d.content) {
      emit((thinking?"</think>\n":"")+d.content);thinking=false;text+=d.content;
    }
    for(const part of d.tool_calls||[]) {
      const i=part.index??0;
      const call=calls.get(i)||{index:i,id:"",type:"function",function:{name:"",arguments:""}};
      if(!Number.isSafeInteger(i) || i<0 || (part.id && call.id && call.id!==part.id)) {failed=true;return;}
      if (part.id) call.id=part.id;
      call.function.name+=part.function?.name||"";
      call.function.arguments+=part.function?.arguments||"";
      calls.set(i,call);
    }
  }
  function push(chunk) {
    if(!chunk || failed) return;
    if(!seen) initial.push(chunk);
    buffer+=chunk;
    if(!buffer.includes("\n")) return;
    const lines=buffer.split("\n");buffer=lines.pop();
    for(const s of lines) line(s.trim());
    if(seen) initial.length=0;
  }
  return {
    feed(e){if(e.type==="chunk" && e.chunk) push(e.chunk);},
    finish(body){
      if(!seen && !initial.length) push(body||"");
      if(buffer) line(buffer.trim());
      if(!seen) {
        try {return JSON.parse(initial.join(""));} catch (_) {throw new Error("流式响应无法解析。");}
      }
      if(thinking) emit("</think>\n");
      if(failed || !done) throw new Error("流式响应中断，未提交工具调用。请先检查请求状态。");
      return {choices:[{finish_reason:finishReason,message:{content:text,reasoning_content:reason,tool_calls:Array.from(calls.values())}}],usage};
    }
  };
}

function tokens(...values) {
  for (const value of values) {
    if (typeof value!=="number" && typeof value!=="string") continue;
    const s=String(value).trim();
    const match=/^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(/^\d{1,3}(,\d{3})+$/.test(s)?s.replace(/,/g,""):s);
    if (!match) continue;
    const n=Number(match[1])*({k:1000,m:1000000}[match[2].toLowerCase()]||1);
    if (Number.isInteger(n) && n>0 && n<=2147483647) return n;
  }
}

function modelOption(row,id) {
  const caps=row.capabilities||{}, limits=row.limit||{};
  // 使用网关当前配置的窗口。max_context_window 是可另行调高的上限。
  const context=tokens(row.context_window,row.context_length,row.contextTokens,row.max_input_tokens,
    caps.context_length,caps.context_window,limits.context,row.inputTokenLimit);
  const output=tokens(row.max_output_tokens,row.outputTokens,row.max_completion_tokens,
    caps.max_output_tokens,limits.output,row.top_provider?.max_completion_tokens,row.outputTokenLimit);
  const name=[row.display_name,row.name,row.magpie_label].find(s=>typeof s==="string" && s.trim());
  const model={id,name:id.startsWith("group/")?"路由组 · "+(name||id.slice(6)):name||id,
    capabilities:{imageInput:row.modalities?.input?.includes("image")===true || caps.supports_vision===true || row.vision===true,
      toolCall:row.tool_call===true || row.supported_parameters?.includes("tools")===true}};
  if (context) model.contextTokens=context;
  if (output) model.outputTokens=context?Math.min(context,output):output;
  const efforts=[row.reasoning_levels,row.supported_reasoning_levels,row.efforts,caps.reasoning_effort]
    .filter(Array.isArray).flat().map(x=>typeof x==="string"?x:x?.effort)
    .filter(x=>typeof x==="string").map(x=>x.toLowerCase().trim());
  const levels=efforts.filter(x=>["minimal","low","medium","high","xhigh","max"].includes(x));
  if (levels.length || row.reasoning===false) model.efforts=[...new Set(levels)];
  if (levels.length) model.canDisableThinking=row.canDisableThinking===true || efforts.some(x=>x==="none"||x==="off");
  const rate=row.free===true?0:row.creditRate??row.rate;
  if (typeof rate==="number" && Number.isFinite(rate) && rate>=0) model.creditRate=rate;
  else if (typeof rate==="string" && /^x?\d+(\.\d+)?$/i.test(rate)) model.creditRate=Number(rate.replace(/^x/i,""));
  return model;
}

async function listModels({eventPayload:{config}}) {
  const {data,has_more} = await request(config, "/models");
  if (has_more===true) throw new Error("网关只返回了部分模型，已暂停同步。");
  if (!Array.isArray(data)) throw new Error("模型列表缺少 data 数组。");
  const seen = new Set(), models = [];
  for (const row of data) {
    const id = row && typeof row.id === "string" && row.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push(modelOption(row,id));
  }
  if(config.providerId && Tools.Files) {
    const path=syncPath(config.providerId);
    if((await Tools.Files.exists(path)).exists) {
      const guard=JSON.parse((await Tools.Files.read(path)).content);
      if(guard.until>Date.now()) {
        if(guard.ids.some(id=>!seen.has(id))) throw new Error("同步期间模型列表发生变化，已中止写入。");
        const current=new Map(models.map(m=>[m.id,m]));
        if(guard.single) {
          const one=current.get(guard.single);
          if(!one) throw new Error("目标模型已不可用。");
          return {models:guard.snapshot.map(m=>m.id===guard.single?mergeLimits(one,m):m)};
        }
        for(const saved of guard.snapshot||[]) mergeLimits(current.get(saved.id),saved);
      }
    }
  }
  return {models};
}

async function testConnection(event) {
  try {
    const {models} = await listModels(event);
    return {success:true, message:models.length ? "网关已连接，可见模型及路由组共 " + models.length + " 个。" :
      "网关已连接，尚未发现模型。请在 Magpie 配置供应商或检查密钥权限。"};
  } catch (e) { return {success:false, error:e.message}; }
}

function toolDefinitions(p) {
  if(!p.config?.enableToolCall) return [];
  const used=new Set();
  return (p.availableTools||[]).filter(t=>t && t.name).map((t,i)=>{
    let name=t.name.replace(/[^a-zA-Z0-9_-]/g,"_").slice(0,64);
    const stem=name.slice(0,44);
    let suffix=0;
    while(used.has(name)) name=stem+"_"+i+"_"+(++suffix);
    used.add(name);
    const properties=Object.create(null),required=[];
    for(const item of t.parametersStructured||[]) {
      if(!item.name) continue;
      const type=({int:"integer",float:"number",double:"number",bool:"boolean"})[item.type]||item.type;
      properties[item.name]={type:["number","integer","boolean","object","array"].includes(type)?type:"string",description:item.description||""};
      if(type==="array") properties[item.name].items={};
      if(item.required) required.push(item.name);
    }
    let parameters={type:"object",properties,required};
    if(!t.parametersStructured?.length && t.parameters) {
      try {
        const parsed=typeof t.parameters==="string"?JSON.parse(t.parameters):t.parameters;
        if(parsed?.type==="object") parameters=parsed;
      } catch (_) {}
    }
    return {original:t.name,wire:{type:"function",function:{name,description:t.description||"",parameters}}};
  });
}

function visionContent(content) {
  const parts=[],re=/data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/]+=*/gi;
  let match,last=0;
  while((match=re.exec(content))) {
    if(match.index>last) parts.push({type:"text",text:content.slice(last,match.index)});
    parts.push({type:"image_url",image_url:{url:match[0]}});
    last=re.lastIndex;
  }
  if (!last) return content;
  if(last<content.length) parts.push({type:"text",text:content.slice(last)});
  return parts;
}

function plainArgument(v) {
  if(v?.kind==="string") return v.text;
  if(v?.kind==="number") return v.number;
  if(v?.kind==="boolean") return v.enabled;
  if(v?.kind==="null") return null;
  if(v?.kind==="array") return v.items.map(plainArgument);
  if(v?.kind==="object") return Object.fromEntries(Object.entries(v.fields.values).map(([k,t])=>[k,plainArgument(t)]));
  return v;
}
function history(turns,p={},defs=[]) {
  const roles = {SYSTEM:"system", SUMMARY:"system", USER:"user", ASSISTANT:"assistant",
    TOOL_CALL:"assistant", TOOL_RESULT:"user", SWITCH:"system"};
  const messages = [];
  const pending=new Map();
  for (const t of turns || []) {
    const kind = String(t.kind).toUpperCase();
    if(defs.length && Array.isArray(t.parts)) {
      const calls=t.parts.filter(x=>x.kind==="tool_call" && x.toolCallId && x.toolName && !x.incomplete);
      if(calls.length) {
        const tool_calls=calls.map(x=>{
          const name=defs.find(d=>d.original===x.toolName)?.wire.function.name||x.toolName;
          pending.set(x.toolCallId,x.toolName);
          return {id:x.toolCallId,type:"function",function:{name,arguments:x.arguments?.values?JSON.stringify(plainArgument({kind:"object",fields:x.arguments})):x.content||"{}"}};
        });
        messages.push({role:"assistant",content:t.parts.filter(x=>x.kind==="markdown").map(x=>x.content).join("")||null,tool_calls});
        if(!t.parts.some(x=>x.kind==="tool_result")) continue;
      }
      const results=t.parts.filter(x=>x.kind==="tool_result" && pending.has(x.toolCallId));
      if(results.length) {
        for(const x of results) {messages.push({role:"tool",tool_call_id:x.toolCallId,content:x.content||""});pending.delete(x.toolCallId);}
        continue;
      }
    }
    if (typeof t.content !== "string" || !t.content.trim()) continue;
    const prefix = kind === "TOOL_RESULT" ? "[工具结果 " + (t.toolName || "") + "]\n" : "";
    const content=prefix+t.content;
    messages.push({role:roles[kind] || "user",content:kind==="USER" && p.config?.enableDirectImageProcessing?visionContent(content):content});
  }
  const clean=[];
  for(let i=0;i<messages.length;i++){
    const m=messages[i];
    if(m.role==="tool") continue;
    if(!m.tool_calls){clean.push(m);continue;}
    const results=new Map();
    while(messages[i+1]?.role==="tool"){
      const r=messages[++i];results.set(r.tool_call_id,r);
    }
    const calls=m.tool_calls.filter(c=>results.has(c.id));
    if(calls.length) clean.push({...m,tool_calls:calls},...calls.map(c=>results.get(c.id)));
    else if(m.content) clean.push({role:m.role,content:m.content});
  }
  return clean;
}

const localLocks=new Set();
async function records(work) {
  if(!Tools.Storage?.objects) return work(null);
  const db=await Tools.Storage.objects.open({path:ToolPkg.getLocalDataDir()+"/runtime.sqlite"});
  try {return await work(db.collection("operations"));}
  finally {await db.close().catch(()=>{});}
}
async function exclusive(id,work) {
  const busy="操作正在进行，请稍后再试。";
  if(localLocks.has(id)) throw new Error(busy);
  localLocks.add(id);
  try {
    return await records(async store=>{
      if(!store) return work();
      const prev=await store.get(id);
      if(prev?.value.until>Date.now()) throw new Error(busy);
      const receipt=await store.put(id,{until:Date.now()+900000},{expectedVersion:prev?.version??null});
      try {return await work();}
      finally {await store.remove(id,{expectedVersion:receipt.version}).catch(()=>{});}
    });
  } finally {localLocks.delete(id);}
}
async function setActivity(id,mode,chatId) {
  return records(async store=>{
    if(!store) return;
    for(let n=0;n<5;n++) {
      const previous=await store.get("activity");
      const active=(previous?.value||[]).filter(v=>v.id!==id && v.until>Date.now());
      if(mode && active.some(v=>v.mode==="maintenance" || mode==="maintenance"))
        throw new Error("网关正在处理请求或维护，请稍后重试。");
      if(mode) active.push({id,mode,chatId:chatId||"",until:Date.now()+900000});
      try {await store.put("activity",active,{expectedVersion:previous?.version??null});return;}
      catch(e){if(n===4) throw e;}
    }
  });
}
async function useGateway(mode,work,chatId) {
  const id=Date.now()+"-"+Math.random();
  await setActivity(id,mode,chatId);
  try {return await work(id);} finally {
    await setActivity(id,null).catch(()=>{});
    if(chatId)await records(async store=>{
      if(store && await store.get("cancel:"+id))await store.remove("cancel:"+id);
    }).catch(()=>{});
  }
}
async function currentChatId() {
  const current=await core("chat","current");
  return typeof current==="string"?current.match(/[0-9a-f]{8}-[0-9a-f-]{27}/i)?.[0]:current?.chatId||current?.id;
}
async function sendMessage({eventPayload:p}) {
  const synthetic=String(p.chatId||"").startsWith("toolpkg-ai-provider:");
  const chatId=synthetic?await currentChatId().catch(()=>null):p.chatId;
  return useGateway("chat",taskId=>generate({...p,chatId,taskId}),chatId);
}
async function generate(p) {
  const model = (p.config.modelId || p.config.modelName || "").trim();
  if (!model) throw new Error("请先选择 Magpie 模型或填写 group/组名。");
  const defs=toolDefinitions(p);
  const messages = history(p.chatHistory,p,defs);
  const last=messages[messages.length-1];
  await attachImages(p,last);
  if (!messages.length) throw new Error("未收到可发送的文本。");
  const body = {model, messages, stream:!!(p.stream && !target(p.config.apiEndpoint) && typeof OkHttpClientBuilder==="function")};
  if (body.stream) body.stream_options={include_usage:true};
  if(defs.length) body.tools=defs.map(d=>d.wire);
  for (const param of p.modelParameters || p.config.modelParameters || []) {
    if (!param || param.isEnabled===false || param.enabled===false) continue;
    const name=param.apiName || param.name;
    const value=param.currentValue ?? param.value;
    if (["max_tokens","max_completion_tokens","max_output_tokens"].includes(name)) {
      const n=tokens(value);
      if (n) body.max_tokens=n;
    } else if (["temperature","top_p","frequency_penalty","presence_penalty","seed","top_k","min_p"].includes(name)) {
      if (Number.isFinite(value)) body[name]=value;
    } else if (name==="stop" && (typeof value==="string" || (Array.isArray(value) && value.every(s=>typeof s==="string")))) {
      body.stop=value;
    } else if (name==="reasoning_effort" && typeof value==="string") body.reasoning_effort=value;
    else if (name==="response_format" && value && typeof value==="object" && !Array.isArray(value)) body.response_format=value;
  }
  const supported=await readOption("effort-"+encodeURIComponent(model).slice(0,96),null).catch(()=>null);
  if(supported?.model===model && supported.endpoint===(p.config.apiEndpoint||endpoint)) {
    if(!supported.levels.length) delete body.reasoning_effort;
    else if(p.enableThinking===false) {
      delete body.reasoning_effort;
      if(supported.toggle) body.reasoning_effort="none";
    } else if(p.enableThinking && !supported.levels.includes(body.reasoning_effort)) {
      body.reasoning_effort=supported.levels.includes("medium")?"medium":supported.levels[0];
    }
  } else if (p.enableThinking===false) delete body.reasoning_effort;
  else if(p.enableThinking===true && !body.reasoning_effort) body.reasoning_effort="medium";
  const started=Date.now();let first=null;
  const r = await request(p.config, "/chat/completions", body,()=>{if(first===null)first=Date.now()-started;},p.chatId,p.taskId);
  const choice = r.choices && r.choices[0];
  const content = choice && choice.message && choice.message.content;
  const text = Array.isArray(content) ? content.map(x => x && x.text || "").join("") : content;
  const thought=choice?.message?.reasoning_content||choice?.message?.reasoning;
  const result={text:(typeof thought==="string" && thought?"<think>"+thought+"</think>\n":"")+(typeof text==="string"?text:"")};
  const end=choice?.finish_reason;
  if(end && !["stop","tool_calls","function_call"].includes(end)) {
    const warning=end==="length"?"回复达到输出上限，内容已截断。":"模型提前结束，回复不完整。";
    result.nonFatalError=warning+"未执行工具调用。";
    if(!result.text.trim()) throw new Error(result.nonFatalError);
  } else if (defs.length && choice?.message?.tool_calls?.length) {
    const seen=new Set(messages.flatMap(m=>(m.tool_calls||[]).map(c=>c.id)));
    result.toolCalls=choice.message.tool_calls.map((call,i)=>{
      if(typeof call.id!=="string" || !call.id.trim() || seen.has(call.id.trim())) throw new Error("工具调用编号重复或缺失，已取消整批调用。");
      seen.add(call.id.trim());
      const def=defs.find(d=>d.wire.function.name===call.function?.name);
      if(!def) throw new Error("模型请求了未注册的工具。");
      let args=call.function.arguments;
      try {if(typeof args==="string") args=JSON.parse(args);} catch (_) {throw new Error("工具参数不完整，未执行。");}
      if(!args || Array.isArray(args) || typeof args!=="object") throw new Error("工具参数格式错误。");
      const required=def.wire.function.parameters.required||[];
      if(required.some(k=>!Object.prototype.hasOwnProperty.call(args,k))) throw new Error("工具缺少必填参数，未执行。");
      return {index:i,id:call.id.trim(),type:"function",function:{name:def.original,arguments:JSON.stringify(args)}};
    });
  }
  if(!result.text.trim() && !result.toolCalls) throw new Error("模型未返回文本，请检查模型能力和输出长度限制。");
  if (r.usage) {
    const u = r.usage;
    result.usage = {};
    for (const [key,value] of [["input",u.prompt_tokens],["output",u.completion_tokens],
      ["cachedInput",u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens]]) {
      if (Number.isFinite(value) && value >= 0) result.usage[key] = value;
    }
  }
  await rememberUsage(p,result,Date.now()-started,first).catch(()=>{});
  return result;
}

async function calculateInputTokens({eventPayload:p}) {
  if(p.config?.modelId && await readOption("gatewayCount",false).catch(()=>false)) {
    try {
      const turns=history(p.chatHistory,p);
      const body={model:p.config.modelId,messages:turns.filter(t=>t.role!=="system").map(t=>{
        if(!Array.isArray(t.content)) return t;
        return {...t,content:t.content.map(part=>{
          if(part.type!=="image_url") return part;
          const [prefix,data]=part.image_url.url.split(",");
          return {type:"image",source:{type:"base64",media_type:prefix.slice(5).split(";")[0],data}};
        })};
      })};
      const system=turns.filter(t=>t.role==="system").map(t=>t.content).join("\n");
      if(system) body.system=system;
      const defs=toolDefinitions(p);
      if(defs.length) body.tools=defs.map(({wire:{function:f}})=>({name:f.name,description:f.description,input_schema:f.parameters}));
      const r=await request(p.config,"/messages/count_tokens",body);
      if(Number.isSafeInteger(r.input_tokens) && r.input_tokens>0) return {tokens:r.input_tokens};
    } catch (_) { /* 网关不提供计数时使用本地估算。 */ }
  }
  let tokens = 0;
  for (const t of p.chatHistory||[]) {
    const content=t.content;
    if(typeof content!=="string") continue;
    let ascii=0;
    for(let i=0;i<content.length;i++) if(content.charCodeAt(i)<128) ascii++;
    tokens+=4+Math.ceil(ascii/4)+content.length-ascii;
  }
  if(p.availableTools?.length) tokens+=Math.ceil(JSON.stringify(p.availableTools).length/4);
  return {tokens};
}

exports.listModels = listModels;
exports.testConnection = testConnection;
exports.sendMessage = sendMessage;
exports.calculateInputTokens = calculateInputTokens;
exports.control = control;
exports.command = command;
exports.startOnOpen = startOnOpen;
exports.captureImages=captureImages;
exports.recoveryHook=recoveryHook;
exports.registerToolPkg = function registerToolPkg() {
  if(typeof ToolPkg.registerChatInputHook==="function") ToolPkg.registerChatInputHook({id:"magpie_images",function:captureImages});
  if(typeof ToolPkg.registerHostEventHook==="function"){
    ToolPkg.registerHostEventHook({id:"magpie_watch",source:"interval",trigger:{kind:"interval",intervalMs:180000},function:recoveryHook});
    for(const topic of ["system.network.changed","system.boot.completed"])
      ToolPkg.registerHostEventHook({id:"magpie_"+topic,source:"broadcast",trigger:{kind:"broadcast",topic},function:recoveryHook});
  }
  for (const event of ["application_on_create","application_on_foreground"]) {
    ToolPkg.registerAppLifecycleHook({id:"magpie_"+event,event,function:startOnOpen});
  }
  ToolPkg.registerAiProvider({
    id:"magpie", displayName:"Magpie", category:"relay", defaultEndpoint:endpoint,
    description:"连接本机或空间设备上的 Magpie 网关。",
    authMethods:[
      {id:"local",kind:"none",label:"本机免密",labels:{zh:"本机免密",en:"Local · no key"}},
      {id:"key",kind:"api_key",label:"网关密钥",labels:{zh:"网关密钥",en:"Gateway key"}}
    ],
    listModels:{function:listModels}, testConnection:{function:testConnection},
    sendMessage:{function:sendMessage}, calculateInputTokens:{function:calculateInputTokens}
  });
  const title = {zh:"Magpie 控制台", en:"Magpie Console"};
  ToolPkg.registerUiRoute({id:"control", route, runtime:"compose_dsl", screen:control, title});
  for (const surface of ["toolbox","main_sidebar_plugins"]) {
    ToolPkg.registerNavigationEntry({id:"magpie_"+surface,route,surface,title,icon:"SettingsInputAntenna"});
  }
  ToolPkg.registerCoreCommand({id:"magpie", name:"magpie", title,
    description:{zh:"列出空间设备、网关模型或切换聊天模型",en:"List devices and select Magpie models"},
    usage:"/magpie [devices | list | sync | refresh <model> | use <model> | version | autostart <on|off|status>] [device-id]", function:command});
  return true;
};

async function core(...args) {
  const raw = await Tools.SoftwareSettings.exec(args);
  if (typeof raw !== "string") return raw;
  try { return JSON.parse(raw); } catch (_) { return raw.trim(); }
}

const local = {node:"",name:"本机",url:endpoint,online:true};
async function devices() {
  const graph = await core("link","space","topology");
  const aliases=await readOption("aliases",{}).catch(()=>({}));
  if (!graph || !Array.isArray(graph.devices)) throw new Error("无法读取空间设备，请检查 Operit Link。");
  return [local, ...graph.devices.filter(d=>typeof d.deviceId==="string" && /^[a-zA-Z0-9_:-][a-zA-Z0-9_.:-]*$/.test(d.deviceId) && d.deviceId !== graph.currentDeviceId)
    .map(d=>({node:d.deviceId,name:"空间 · "+String(aliases?.[d.deviceId] || d.deviceName || d.deviceId).replace(/[\x00-\x1f|\u202a-\u202e\u2066-\u2069]/g," ").slice(0,48)+" · "+d.deviceId.slice(-6),
      online:d.online === true,url:nodePrefix+d.deviceId+"/v1"}))];
}

async function profiles() {
  const r = await core("model","provider-list");
  if (Array.isArray(r.providers)) return r.providers.filter(p=>p.providerTypeId===typeId);
  if (typeof r!=="string" || !/Providers:| \| /.test(r)) throw new Error("无法读取 Operit 供应商列表。");
  return r.split(/\r?\n/).filter(line=>line.startsWith("- ") && line.split(" | ")[2]===typeId).map(line=>{
    const cols=line.slice(2).split(" | ");
    return {id:cols[0],name:cols[1],endpoint:cols[cols.length-1].trim()};
  });
}

async function findProfile(device) {
  return (await profiles()).find(p=>p.id===device.id || (!device.id && (p.endpoint || endpoint).replace(/\/+$/,"")===device.url));
}

async function inventory(device) {
  const p=await findProfile(device);
  if (!p) return (await listModels({eventPayload:{config:{apiEndpoint:device.url}}})).models.map(m=>m.id);
  const r=await core("model","provider-model-available-list",p.id,"fetched");
  if (Array.isArray(r)) return r.map(m=>m.modelId || m.id).filter(Boolean);
  if (typeof r!=="string" || !/Available provider models| \| source: /.test(r))
    throw new Error("模型列表不可用，请检查网关连接与密钥。");
  return r.split(/\r?\n/).filter(x=>x.startsWith("- ") && x.includes(" | source: ")).map(x=>x.slice(2).split(" | source: ")[0]);
}

function syncPath(id) {return ToolPkg.getLocalDataDir()+"/sync-"+encodeURIComponent(id)+".json";}
async function saveLocal(path,value) {
  const dir=ToolPkg.getLocalDataDir();
  if (!(await Tools.Files.exists(dir)).exists) await Tools.Files.mkdir(dir,true);
  await Tools.Files.write(path,JSON.stringify(value));
}
function mergeLimits(model,old) {
  if(!model) return;
  if(!model.contextTokens && old.contextTokens) model.contextTokens=old.contextTokens;
  if(!model.outputTokens && old.outputTokens) model.outputTokens=Math.min(old.outputTokens,model.contextTokens||Infinity);
  return model;
}
function savedSpec(profile) {
  const v=profile.listed||{};
  const m={id:profile.id,name:v.name||profile.id,contextTokens:v.context?.maxContextTokens,
    outputTokens:v.maxOutputTokens,creditRate:v.creditRate??undefined};
  if(v.capabilities) m.capabilities={imageInput:v.capabilities.directImage,toolCall:v.capabilities.toolCall};
  if(v.thinking) {
    m.efforts=v.thinking.efforts||[];
    m.canDisableThinking=v.thinking.toggle;
  }
  return JSON.parse(JSON.stringify(m));
}
async function syncModels(device,single) {
  return exclusive("models",()=>syncUnlocked(device,single));
}
async function syncUnlocked(device,single) {
  const p=await findProfile(device);
  if (!p) throw new Error("请先选用一个模型，创建 Magpie 供应商。");
  const info=await core("model","provider-show",p.id);
  const saved=typeof info==="string"?info.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>s.slice(2).trim()):info.models.map(m=>m.id);
  const ids=await inventory(device);
  const live=new Set(ids);
  if(single && !saved.includes(single)) {
    if(!live.has(single)) throw new Error("目标模型已不可用。");
    await core("model","provider-model-add",p.id,single);
    return "已添加 "+single;
  }
  const missing=(single?[single]:saved).filter(id=>!live.has(id));
  if (!live.size || missing.length) throw new Error("网关列表不完整，已保留原配置。缺少："+(missing.slice(0,3).join("、")||"全部模型"));
  const path=syncPath(p.id);
  const snapshot=[];
  for(const id of saved) {
    const profile=await core("model","profile-show",p.id,id);
    if(profile?.id!==id) throw new Error("未读到原模型参数，已取消同步。");
    snapshot.push(savedSpec(profile));
  }
  await saveLocal(optionPath("lastModels-"+encodeURIComponent(p.id)),{provider:p.id,at:Date.now(),models:snapshot});
  await saveLocal(path,{ids:single?[single]:saved,snapshot,single:single||"",until:Date.now()+900000});
  try {
    const r=await core("model","provider-model-sync",p.id);
    const match=typeof r==="string" && r.match(/removed (\d+).*total (\d+)/i);
    const removed=Number(match?match[1]:r.removedCount),total=Number(match?match[2]:r.totalCount);
    if(removed>0) throw new Error("OP 报告移除 "+removed+" 个模型，请检查模型绑定。");
    if(removed!==0 || !Number.isInteger(total) || total<saved.length) throw new Error("无法确认同步结果，请刷新模型。");
    const after=await core("model","provider-show",p.id);
    const ids=typeof after==="string"?after.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>s.slice(2).trim()):after.models.map(m=>m.id);
    if(ids.length!==total || saved.some(id=>!ids.includes(id))) throw new Error("同步结果与 OP 现有模型不一致。");
    return single?"已刷新 "+single:"已同步 "+total+" 个模型和路由组";
  } finally {await saveLocal(path,{until:0,ids:[]});}
}

async function choose(device,model) {
  return exclusive("models",()=>chooseUnlocked(device,model));
}
async function chooseUnlocked(device,model) {
  let p=await findProfile(device);
  if (!p) {
    const result=await core("model","provider-create","Magpie · "+device.name,typeId,device.url,"--auth-method","local");
    const id=result.providerId || (String(result).match(/Created provider (\S+)/)||[])[1];
    if (!id) throw new Error("创建供应商失败，请检查 Operit 模型设置。");
    p={id,models:[]};
  }
  if (!Array.isArray(p.models)) {
    const info=await core("model","provider-show",p.id);
    p.models=typeof info==="string" ? info.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>({id:s.slice(2)})) : info.models;
  }
  if (!(p.models||[]).some(m=>m.id===model)) await core("model","provider-model-add",p.id,model);
  await core("model","use",p.id,model);
  await remembered(device,model).catch(()=>{});
  try {
    const current=await core("model","profile-show",p.id,model);
    if(current?.listed) await saveLocal(optionPath("effort-"+encodeURIComponent(model).slice(0,96)),
      {model,endpoint:device.url,levels:current.listed.thinking?.efforts||[],toggle:!!current.listed.thinking?.toggle});
  } catch (_) {}
  return "已将聊天模型切换为 "+device.name+" · "+model;
}

async function command({eventPayload:{args=[]}}) {
  const [op="list",arg,node]=args;
  if(op==="service") return {stdout:await serviceCommand(arg)+"\n"};
  if(op==="cancel")return {stdout:await cancelCurrent()+"\n"};
  if (op==="version") {
    const message=await versionAction();
    return {stdout:message+"\n",json:{message}};
  }
  if (op==="autostart") {
    if (arg==="on" || arg==="off") {await setAuto(arg==="on");await saveLocal(optionPath("paused"),false);}
    else if (arg && arg!=="status") throw new Error("用法：/magpie autostart on、off 或 status");
    const enabled=await autoEnabled();
    return {stdout:"Magpie 随 Operit 启动："+(enabled?"已开启":"已关闭")+"\n",json:{enabled}};
  }
  if (op==="devices") {
    const list=await devices();
    return {stdout:list.map(d=>d.name+" · "+(d.node||"local")+" · "+(d.online?"在线":"离线")).join("\n")+"\n",json:list};
  }
  const id=op==="use" || op==="refresh"?node:arg;
  const device=!id || id==="local"?local:(await devices()).find(d=>d.node===id);
  if (!device || !device.online) throw new Error("设备离线或不在当前空间。");
  if (op==="sync" || op==="refresh") {
    if(op==="refresh" && !arg) throw new Error("请指定模型 ID。");
    const message=await syncModels(device,op==="refresh"?arg:undefined);
    return {stdout:message+"\n",json:{message}};
  }
  if (op!=="list" && op!=="use") throw new Error("用法：/magpie devices、/magpie list、/magpie sync 或 /magpie use 模型ID [设备ID]");
  const ids=await inventory(device);
  if (op==="list") return {stdout:device.name+" · "+ids.length+" 个模型和路由组\n"+ids.join("\n")+"\n",json:ids};
  if (!ids.includes(arg)) throw new Error("该设备没有此模型，请先使用 /magpie list 查询。");
  return {stdout:(await choose(device,arg))+"\n",json:{model:arg,device:device.node||"local"}};
}

// 管理链接只在当前会话中使用，不写入供应商配置。
function consoleLink(text) {
  const normalized=String(text).replace(/\x1b\[[0-9;]*m/g,"").replace(/\r?\n(?=[a-zA-Z0-9_.~-]+(?:\r?\n|$))/g,"");
  const hits=normalized.match(/http:\/\/127\.0\.0\.1:\d{1,5}\/[?#]k=[a-zA-Z0-9_.~-]{16,}/g);
  return hits ? hits[hits.length-1] : "";
}

const mobilePath='PATH="$HOME/.local/share/operit-magpie/bin:$PATH" ';
const androidHint="请在 Operit 终端设置中启用 Linux（PRoot）或连接 Termux，设为默认终端后重试。";
function assetName(kind) {
  if (!["termux","proot","chroot"].includes(kind)) throw new Error(androidHint);
  return kind==="termux"?"magpie-cli-android-arm64":"magpie-cli-linux-arm64";
}
const fallbackRelease={tag:"v0.1.6918",digests:{
  "magpie-cli-android-arm64":"f746d5d075298d1ad03431c27e7788115b71b936974b5fa1fd430855a804eefe",
  "magpie-cli-linux-arm64":"e0be79c8ca21cdefb7290df1f812e55667983f8668fd86d0e0a80f503a94fbbb"
}};
async function latestRelease(kind) {
  const name=assetName(kind);
  const r=await Tools.Net.http({url:"https://api.github.com/repos/yetone/magpie-releases/releases/latest",
    method:"GET",responseType:"text",headers:{Accept:"application/vnd.github+json","User-Agent":"Operit-Magpie"},
    connect_timeout:5,read_timeout:10});
  if (Number(r.statusCode)!==200) throw new Error("查询 Magpie 正式版失败，HTTP "+r.statusCode);
  const data=JSON.parse(r.content);
  const asset=(data.assets||[]).find(a=>a.name===name);
  if (!/^v\d+\.\d+\.\d+$/.test(data.tag_name) || !asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest))
    throw new Error("官方发行信息缺少对应架构的文件或 SHA-256。");
  return {tag:data.tag_name,size:Number.isSafeInteger(asset.size)?asset.size:0,digests:{[name]:asset.digest.slice(7)}};
}
function mobileInstaller(kind,release=fallbackRelease) {
  const asset=assetName(kind);
  const sha=release.digests[asset];
  const url="https://github.com/yetone/magpie-releases/releases/download/"+release.tag+"/"+asset;
  // 使用独立目录，保留用户在其他位置安装的版本。
  return [
    '( umask 077',
    'case "$(uname -m)" in aarch64|arm64) ;; *) exit 41 ;; esac',
    'test -n "$HOME" || exit 42',
    'd="$HOME/.local/share/operit-magpie/bin"',
    'if test -s "$d/magpie"; then chmod 700 "$d/magpie" || exit 42; exit 0; fi',
    'mkdir -p "$d" || exit 42',
    'command -v sha256sum >/dev/null || exit 43',
    'hash='+sha,
    'valid() { test -f "$1" && echo "$hash  $1" | sha256sum -c - >/dev/null 2>&1; }',
    'f="$d/.download.$hash"; touch "$f" || exit 42',
    'space=$(df -Pk "$d" 2>/dev/null | awk "END {print \\$4}" 2>/dev/null || true)',
    'partial=$(wc -c < "$f")',
    'case "$space" in ""|*[!0-9]*) ;; *) [ "$((space+partial/1024))" -ge '+Math.ceil((release.size||115343360)/1024+8192)+' ] || exit 50 ;; esac',
    'url='+url,
    'if ! valid "$f"; then',
    'if command -v curl >/dev/null; then (curl -fLsS --connect-timeout 15 --retry 2 --max-time 180 -o "$f" -C - "$url" || { rc=$?; [ "$rc" -eq 33 ] || exit "$rc"; curl -fLsS --connect-timeout 15 --max-time 180 -o "$f" "$url"; }) &',
    'elif command -v wget >/dev/null; then wget -c -q -T 60 -t 2 -O "$f" "$url" &',
    'else exit 44; fi',
    'pid=$!; while kill -0 "$pid" 2>/dev/null; do echo "MAGPIE_BYTES=$(wc -c < "$f")"; sleep 1; done; wait "$pid" || exit 45',
    'valid "$f" || { rm -f -- "$f"; exit 46; }',
    'fi',
    'test ! -s "$d/magpie" || exit 0',
    'chmod 700 "$f" && mv -f "$f" "$d/magpie" || exit 42',
    ')'
  ].join("\n");
}

function safeDiagnostic(raw) {
  return String(raw || "").replace(/\x1b\[[0-9;]*[a-zA-Z]/g,"")
    .split(/\r?\n/).filter(s=>s.trim() && !/https?:|[?#]k=|token|secret|password|authorization|api.?key|magpie_web_key|cookie/i.test(s))
    .map(s=>s.replace(/[\w.+-]+@[\w.-]+/g,"[邮箱]").replace(/(?:sk-|gh[pousr]_)[\w.-]+|[a-zA-Z0-9_.~-]{24,}/gi,"[已隐藏]")).slice(-6).join("\n").trim().slice(-450);
}
function failure(stage,r,kind) {
  const code=Number(r.exitCode);
  const errors={41:"仅支持 ARM64 安卓手机。",42:"检查终端主目录权限、mktemp 和剩余空间。",
    43:"终端缺少 sha256sum，请安装 coreutils。",44:"终端缺少 curl 或 wget。",
    45:"GitHub 下载失败，请检查网络后重试。",46:"SHA-256 校验失败，未安装。",
    50:"终端空间不足，清理空间后再试。",126:"文件不可执行，请检查终端的执行权限或换用 Termux。",
    127:"未找到可执行文件或运行环境不匹配。",137:"进程被系统终止，请检查可用内存和后台限制。"};
  const detail=safeDiagnostic(r.output);
  return new Error(stage+" · "+kind+" · 退出码 "+code+"\n"+(errors[code]||"请查看终端的运行记录。")+(detail?"\n"+detail:""));
}

const owned=new Map();
function optionPath(key){return ToolPkg.getLocalDataDir()+"/"+key+".json";}
async function readOption(key,fallback) {
  if(!Tools.Files) return fallback;
  const path=optionPath(key);
  if(!(await Tools.Files.exists(path)).exists) return fallback;
  return JSON.parse((await Tools.Files.read(path)).content);
}
function ownerKey(name){return name.endsWith("Web")?"ownedWeb":"ownedGateway";}
async function trackSession(name,r) {
  if(!r.sessionId || !r.timedOut) return r;
  const key=ownerKey(name);
  owned.set(key,r.sessionId);
  if(Tools.Files) await saveLocal(optionPath(key),r.sessionId);
  return r;
}
async function runningSession(host,name,info) {
  try {
    const raw=await host.SoftwareSettings.exec(["terminal","sessions"]);
    const list=typeof raw==="string"?JSON.parse(raw):raw;
    const key=ownerKey(name);
    const id=host===Tools?await readOption(key,owned.get(key)):null;
    return list.find(s=>id && s.sessionId===id && s.commandRunning && (!info || !s.terminal || s.terminal===info.terminal) &&
      (s.sessionName===name || s.sessionName.startsWith(name+"_profile_")));
  } catch (_) {return undefined;}
}

const managedExe='"$HOME/.local/share/operit-magpie/bin/magpie"';
const webArgs=" web --addr 127.0.0.1:0 --no-open";
const findExe='bin='+managedExe+'; if [ ! -s "$bin" ]; then bin=$(command -v magpie) || exit 47; fi; if [ ! -x "$bin" ]; then chmod 700 "$bin" || exit 42; fi; ';
function profile(info) {
  return info.defaultProfileId?{profileId:info.defaultProfileId}:{};
}

// 仅按设备保存，避免空间同步在其他手机上启动进程。
function preferencePath() {
  return ToolPkg.getLocalDataDir().replace(/\/+$/,"")+"/autostart.json";
}
async function autoEnabled() {
  const path=preferencePath();
  if (!(await Tools.Files.exists(path)).exists) return false;
  return JSON.parse((await Tools.Files.read(path)).content).enabled===true;
}
async function setAuto(enabled) {
  const dir=ToolPkg.getLocalDataDir();
  if (!(await Tools.Files.exists(dir)).exists) await Tools.Files.mkdir(dir,true);
  await Tools.Files.write(preferencePath(),JSON.stringify({enabled}));
  if (await autoEnabled()!==enabled) throw new Error("自启设置未保存，请检查本机插件目录。");
}
async function health(host=Tools) {
  const begin=Date.now();
  try {
    const r=await host.Net.http({url:endpoint+"/models",method:"GET",connect_timeout:2,read_timeout:3,follow_redirects:false});
    if(Number(r.statusCode)===200) {
      try {if(Array.isArray(JSON.parse(r.content).data)) return "在线 · "+(Date.now()-begin)+" ms";} catch (_) {}
    }
    return "端口已占用 · HTTP "+r.statusCode;
  } catch (_) {return "未连接";}
}
async function stopManaged(host=Tools) {
  let closed=0;
  for (const name of ["Operit Magpie Web","Operit Magpie Gateway"]) {
    const session=await runningSession(host,name);
    if(session) {
      const result=await host.System.terminal.close(session.sessionId);
      if(result?.closed===false) throw new Error("终端未关闭，请检查服务状态。");
      closed++;
    }
  }
  return closed;
}
let starting,lastStart=0;
async function ensureGateway() {
  return exclusive("service",()=>startGateway());
}
async function startGateway() {
  const state=await health();
  if(state!=="未连接") return state;
  if(Date.now()-lastStart<12000) return "启动中";
  const gateway=await runningSession(Tools,"Operit Magpie Gateway");
  const web=await runningSession(Tools,"Operit Magpie Web");
  if (gateway || web) {
    await Tools.System.sleep(1500);
    const check=await health();
    if(check!=="未连接") return check;
    if(web && !consoleLink((await Tools.System.terminal.screen(web.sessionId)).content)) return "正在安装或启动";
    if(gateway) await useGateway("maintenance",()=>Tools.System.terminal.close(gateway.sessionId));
  }
  const t=Tools.System.terminal;
  const info=await t.info();
  const mobile=String(info.platform).toLowerCase()==="android";
  if (mobile) assetName(info.terminal);
  const command=mobile?findExe+'exec "$bin" serve':"magpie serve";
  const r=await t.run({sessionName:"Operit Magpie Gateway",command,waitMs:1200,...profile(info)});
  await trackSession("Operit Magpie Gateway",r);
  if (!r.timedOut && Number(r.exitCode)===47) return "尚未安装，请先点「安装或打开 Magpie」";
  if (!r.timedOut && r.exitCode!==0) throw failure("自启失败",r,info.terminal);
  lastStart=Date.now();
  let ready=await health();
  for(let n=0;n<8 && ready==="未连接" && Tools.System.sleep;n++){
    await Tools.System.sleep(n<3?500:1000);
    ready=await health();
  }
  if(ready==="未连接" && r.sessionId && t.screen) {
    const screen=await t.screen(r.sessionId);
    if(screen.commandRunning===false) throw new Error("网关进程已退出，请检查终端和 Magpie 安装。");
    return "启动等待超时，请在设备页检查连接";
  }
  return ready==="未连接"?"启动中，请稍后诊断":ready;
}
async function startOnOpen() {
  if (starting) return starting;
  starting=(async()=>{
    try {
      if (await autoEnabled() && !await readOption("paused",false)) await ensureGateway();
    } catch (e) { console.warn("Magpie 自启失败："+safeDiagnostic(e.message)); }
  })();
  try {await starting;} finally {starting=undefined;}
}

async function versionAction(update=false) {
  const t=Tools.System.terminal;
  const info=await t.info();
  const mobile=String(info.platform).toLowerCase()==="android";
  if (mobile) assetName(info.terminal);
  const prefix=mobile?findExe+'exec "$bin"':"magpie";
  const guardedUpdate=findExe+'backup="$bin.operit-backup"; cp -p "$bin" "$backup.tmp" && mv -f "$backup.tmp" "$backup" || exit 42; '+
    'if "$bin" update && "$bin" --version >/dev/null; then exit 0; fi; mv -f "$backup" "$bin" || exit 49; exit 48';
  let r=await t.run({sessionName:"Operit Magpie "+(update?"Update":"Version"),
    command:mobile && update?guardedUpdate:prefix+(update?" update":" --version"),waitMs:3000,...profile(info)});
  const sid=r.sessionId;
  for (let i=0;r.timedOut && i<(update?120:3);i++) r=await t.wait(sid,5000);
  if (r.timedOut) return "任务仍在运行，可在 Operit 终端查看进度。";
  if (r.exitCode===47) return "本机还没有 Magpie，请先安装。";
  if (r.exitCode===48) throw new Error("更新失败，已恢复原主程序。");
  if (r.exitCode===49) throw new Error("自动恢复失败，旧版保留在主程序旁的 .operit-backup 文件中。");
  if (r.exitCode!==0) throw failure(update?"更新失败":"检查版本失败",r,info.terminal);
  if (update) return "官方更新命令已完成。\n"+await versionAction(false);
  const current=(String(r.output).match(/\b\d+\.\d+\.\d+\b/)||[])[0];
  if (!current) return "未能识别主程序版本。"+safeDiagnostic(r.output);
  const label="本机 Magpie "+current;
  if (!mobile) return label;
  try {
    const release=await latestRelease(info.terminal);
    return label+(release.tag==="v"+current?" · 已是最新正式版":" · 官方正式版 "+release.tag);
  } catch (_) {return label+" · 暂时无法查询官方版本";}
}

async function installAndroid(notify) {
  const t=Tools.System.terminal;
  const info=await t.info();
  if (String(info.platform).toLowerCase()!=="android") throw new Error("请在安卓手机本机运行安装。");
  const sessionName="Operit Magpie Web";
  const old=await runningSession(Tools,sessionName,info);
  assetName(info.terminal);
  notify("正在检查本机组件…");
  const run=async command=>trackSession(sessionName,await t.run({sessionName,command,waitMs:1800,...profile(info)}));
  let r=old?{sessionId:old.sessionId,timedOut:true}:await run(findExe+'echo MAGPIE_READY && exec "$bin"'+webArgs);
  let bytes=0;
  let sid=r.sessionId;
  let ready=false;
  for (let n=0;n<120;n++) {
    let screen={};
    if (r.timedOut) {
      try {screen=await t.screen(sid);} catch (_) { /* 已结束时读取最终回执。 */ }
    }
    const output=[r.output,screen.content].filter(Boolean).join("\n");
    ready=ready || output.includes("MAGPIE_READY");
    if (!r.timedOut && !ready && Number(r.exitCode)===47 && !bytes) {
      notify("未找到本机程序，正在查询最新正式版…");
      const release=await latestRelease(info.terminal).catch(()=>fallbackRelease);
      bytes=release.size||-1;
      r=await run(mobileInstaller(info.terminal,release)+' && echo MAGPIE_READY && exec '+managedExe+webArgs);
      sid=r.sessionId;
      continue;
    }
    if (!r.timedOut) throw failure(ready?"启动失败":"安装失败",{...r,output},info.terminal);
    const link=consoleLink(screen.content) || consoleLink(r.output);
    if(link && screen.commandRunning!==false) return link;
    const counters=output.match(/MAGPIE_BYTES=\s*\d+/g)||[];
    const received=Number((counters.pop()||"").split("=")[1]||0);
    notify(ready?"正在启动本机管理页…":received?"下载 Magpie · "+(bytes>0?Math.min(100,Math.floor(received*100/bytes))+"% · ":"")+(received/1048576).toFixed(1)+" MB":"正在下载或校验 Magpie · "+(n*5+2)+" 秒");
    r=await t.wait(sid,ready?900:5000);
  }
  throw new Error("等待超时，请查看 Operit Magpie Web 终端。再次点击可重连。");
}

async function executable(terminal) {
  const info=await terminal.info();
  return String(info.platform).toLowerCase()==="android" ? mobilePath+"magpie" : "magpie";
}

async function launch(device,web) {
  if (device.id || (web && device.node)) throw new Error("管理页面仅可在网关本机启动。");
  const host=device.node?await deviceTools(device.node,30000):Tools;
  const terminal=host.System.terminal;
  const name=web?"Operit Magpie Web":"Operit Magpie Gateway";
  if(!web && !device.node) return ensureGateway();
  if(!web && (await health(host))!=="未连接") return "";
  let session=await runningSession(host,name);
  let screen;
  let receipt;
  if (!session) {
    const exe=await executable(terminal);
    receipt=await terminal.run({sessionName:name,command:exe+(web?webArgs:" serve"),waitMs:2400});
    session=receipt;
    if(!device.node) await trackSession(name,receipt);
    if (!receipt.timedOut && receipt.exitCode!==0) throw failure("启动失败",receipt,receipt.terminal || "终端");
  }
  const sid=session.sessionId;
  if (!web) return "";
  for (let n=0;n<25;n++) {
    screen=await terminal.screen(sid);
    const url=consoleLink(screen.content) || consoleLink(receipt && receipt.output);
    if (url) return url;
    if (!screen.commandRunning) break;
    await new Promise(resolve=>setTimeout(resolve,350));
  }
  throw new Error("未取得管理链接，请检查 Magpie Web 终端。");
}

async function inspectGateway(device,action) {
  const host=device.node?await deviceTools(device.node,30000):Tools;
  const terminal=host.System.terminal;
  const receipt=await terminal.hiddenExec((await executable(terminal))+(action==="quota"?" quota":action==="usage"?" usage 7d":" groups"),
    {executorKey:"magpie-inspect",timeoutMs:20000});
  if (receipt.timedOut || receipt.exitCode!==0) throw new Error("未能读取网关信息，请检查目标设备的终端与 Magpie 安装。");
  return receipt.output.replace(/\x1b\[[0-9;]*m/g,"").replace(/[\w.+-]+@[\w.-]+/g,"[邮箱]")
    .replace(/(?:sk-|gh[pousr]_)[\w.-]+|[?#]k=[\w.~-]+/gi,"[已隐藏]").trim() || "暂无数据";
}

function describeModel(m) {
  const c=m.capabilities||{};
  return [m.name||m.id,m.id,m.contextTokens?"上下文 "+m.contextTokens:"",m.outputTokens?"最大输出 "+m.outputTokens:"",
    c.imageInput?"图片输入":"",c.toolCall?"工具调用":"",m.efforts?.length?"推理 "+m.efforts.join(" / "):"",
    m.creditRate!==undefined?"额度倍率 "+m.creditRate:""].filter(Boolean).join("\n");
}
async function previewImage(ctx,device,id,prompt) {
  if(device.id) throw new Error("请选择本机或空间设备。");
  const pick=await ctx.openFilePicker({picker:"image",allowMultiple:false,maxContentBytes:10485760});
  if(pick.cancelled || !pick.files?.length) return "已取消选图";
  const file=pick.files[0];
  const mime=file.mimeType || "image/"+String(file.name||file.path).split(".").pop().replace(/^jpg$/i,"jpeg");
  if(!/^image\/(jpeg|png|webp|gif)$/i.test(mime) || file.size>10485760) throw new Error("请选择 10 MB 内的 PNG、JPEG、WebP 或 GIF。");
  const image=file.contentBase64||(await Tools.Files.readBinary(file.path)).contentBase64;
  if(!image) throw new Error("未读到图片内容。");
  const result=await sendMessage({eventPayload:{config:{modelId:id,apiEndpoint:device.url,enableDirectImageProcessing:true},
    chatHistory:[{kind:"USER",content:(prompt||"请描述这张图片。")+"\ndata:"+mime+";base64,"+image}]}});
  return result.text;
}
// 只使用宿主提交事件确认的附件，消息正文中的文件路径不能作为读取授权。
async function captureImages(event) {
  const p=event.eventPayload||{};
  if((event.eventName||event.event)!=="submit_requested" || !p.chatId || !Array.isArray(p.attachments)) return;
  try {
    if(!await readOption("chatImages",false)) return;
    let me="";
    if(p.attachments.some(f=>f.nodeId)) me=(await core("link","space","topology")).currentDeviceId;
    const files=p.attachments.filter(f=>(!f.nodeId || f.nodeId===me) && /^image\/(jpeg|png|webp|gif)$/i.test(f.mimeType||"") &&
      (f.vfsPath||f.filePath) && f.fileSize>0 && f.fileSize<=10485760)
      .map(f=>({path:f.vfsPath||f.filePath,type:f.mimeType,size:f.fileSize}));
    await records(async db=>{
      if(!db) return;
      const key="images:"+p.chatId;
      if(files.length && files.length===p.attachments.filter(f=>/^image\//i.test(f.mimeType||"")).length && files.length<=4 && files.reduce((n,f)=>n+f.size,0)<=10485760)
        await db.put(key,{until:Date.now()+180000,files});
      else if(await db.get(key)) await db.remove(key);
    });
  } catch (_) {console.warn("Magpie 未能登记图片附件");}
}

async function attachImages(p,last) {
  if(!last || last.role!=="user" || typeof last.content!=="string" ||
    !/<link\b[^>]*\btype\s*=\s*["']?image\b/i.test(last.content)) return;
  const missing="OP 仅提供图片引用，请在服务页开启聊天图片并重新选图，或在控制台选图识别。";
  if(!p.chatId || !p.config.enableDirectImageProcessing || !await readOption("chatImages",false)) throw new Error(missing);
  const key="images:"+p.chatId;
  const entry=await records(db=>db?.get(key));
  if(!entry || entry.value.until<Date.now()) throw new Error(missing);
  const parts=[];
  if((last.content.match(/<link\b[^>]*\btype\s*=\s*["']?image\b/gi)||[]).length!==entry.value.files.length)
    throw new Error(missing);
  for(const f of entry.value.files) {
    const escaped=f.path.replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/'/g,"&#39;");
    if(!last.content.includes('<attachment id="'+escaped+'"')) throw new Error(missing);
    const info=await Tools.Files.exists(f.path);
    if(!info.exists || info.size!==f.size) throw new Error("图片已变更，请重新选图。");
    const data=await Tools.Files.readBinary(f.path);
    if(!data.contentBase64 || data.contentBase64.length>Math.ceil(f.size/3)*4) throw new Error(missing);
    parts.push({type:"image_url",image_url:{url:"data:"+f.type+";base64,"+data.contentBase64}});
  }
  const text=last.content.replace(/<link\b[^>]*\btype\s*=\s*["']?image\b[^>]*>(?:\s*<\/link>)?\s*<attachment\b[^>]*>[\s\S]*?<\/attachment>/gi,"").trim();
  if(text) parts.unshift({type:"text",text});
  last.content=parts;
  await records(db=>db.remove(key,{expectedVersion:entry.version})).catch(()=>{});
}

function boundedStrings(values,max=2000) {
  return Array.from(new Set((Array.isArray(values)?values:[]).filter(v=>typeof v==="string" && v.length<=512 && !/[\x00-\x1f]/.test(v)))).slice(0,max);
}
async function settingsSnapshot(portable=true) {
  const keys=["favorites","aliases","recent","blocked","lowQuota","gatewayCount","chatImages","boot","recover","quotaAlerts"];
  const settings={};
  for(const k of keys) settings[k]=await readOption(k,null);
  if(portable) for(const key of ["favorites","recent"]) settings[key]=boundedStrings(settings[key]).filter(x=>x.startsWith(endpoint+"#") || x.startsWith(nodePrefix));
  return {format:"operit.magpie.settings",version:1,auto:await autoEnabled(),settings};
}
function normalizeSettings(data) {
  if(data?.format!=="operit.magpie.settings" || data.version!==1 || !data.settings) throw new Error("请选择 Magpie 插件导出的设置文件。");
  const src=data.settings;
  const aliases={};
  for(const [id,name] of Object.entries(src.aliases||{})) {
    if(/^[a-zA-Z0-9_.:-]{1,256}$/.test(id) && typeof name==="string" && name.trim()) aliases[id]=name.trim().replace(/[\x00-\x1f|]/g,"").slice(0,32);
  }
  return {favorites:boundedStrings(src.favorites),recent:boundedStrings(src.recent,20),aliases,
    blocked:boundedStrings(src.blocked),lowQuota:Math.max(1,Math.min(99,Number(src.lowQuota)||20)),
    gatewayCount:src.gatewayCount===true,chatImages:src.chatImages===true,boot:src.boot===true,recover:src.recover===true,quotaAlerts:src.quotaAlerts===true};
}
async function exportSettings(ctx) {
  const snapshot=await settingsSnapshot();
  const result=await ctx.saveFile({suggestedName:"magpie-settings.json",extensions:["json"],mimeType:"application/json",content:JSON.stringify(snapshot,null,2)});
  return result.cancelled?"已取消":"已导出插件设置";
}
async function importSettings(ctx) {
  const pick=await ctx.openFilePicker({picker:"document",allowMultiple:false,mimeTypes:["application/json"],maxContentBytes:1048576});
  if(pick.cancelled || !pick.files?.length) return null;
  const file=pick.files[0];
  if(file.size>1048576) throw new Error("设置文件超过 1 MB。");
  const raw=file.contentBase64?decodeUtf8(file.contentBase64):(await Tools.Files.read(file.path)).content;
  const data=JSON.parse(raw);
  return {settings:normalizeSettings(data),auto:data.auto===true};
}
function decodeUtf8(value) {
  const abc="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let acc=0,bits=0,out=[];
  for(const ch of value.replace(/\s|=/g,"")){
    const n=abc.indexOf(ch);
    if(n<0) throw new Error("设置文件编码错误。");
    acc=(acc<<6)|n;bits+=6;
    if(bits>=8){bits-=8;out.push("%"+((acc>>bits)&255).toString(16).padStart(2,"0"));}
  }
  return decodeURIComponent(out.join(""));
}
async function applySettings(data) {
  const previous=await settingsSnapshot(false);
  const write=async obj=>{
    for(const [k,v] of Object.entries(obj.settings)) await saveLocal(optionPath(k),v);
    await setAuto(obj.auto);await saveLocal(optionPath("paused"),false);
  };
  await saveLocal(optionPath("beforeImport"),previous);
  try {await write(data);}
  catch(e) {await write({auto:previous.auto,settings:normalizeSettings(previous)});throw e;}
}
async function remembered(device,id) {
  const all=boundedStrings(await readOption("recent",[]),20);
  const value=device.url+"#"+id;
  await saveLocal(optionPath("recent"),[value,...all.filter(x=>x!==value)].slice(0,20));
}
async function bulkModels(device,ids,remove) {
  return exclusive("models",async()=>{
    const p=await findProfile(device);
    if(!p) throw new Error("请先选用一个模型以创建供应商。");
    const info=await core("model","provider-show",p.id);
    const existing=typeof info==="string"?info.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>s.slice(2).trim()):info.models.map(m=>m.id);
    const current=await core("model","show").catch(()=>null);
    const live=remove?null:new Set(await inventory(device));
    if(remove && (!current || (typeof current==="string"?!/^Model [^:\r\n]+:.+/.test(current):!current.providerId || !current.modelId))) throw new Error("无法核对当前模型，已取消移除。");
    const selected=boundedStrings(ids).filter(id=>remove?existing.includes(id):!existing.includes(id) && live.has(id));
    if(remove && selected.length>=existing.length) throw new Error("请至少保留一个模型。");
    const failed=[],skipped=[];let ok=0;
    for(const id of selected) {
      if(remove && (typeof current==="string"?current.split(/\r?\n/)[0]==="Model "+p.id+":"+id:current.providerId===p.id && current.modelId===id)) {skipped.push(id);continue;}
      try {await core("model",remove?"delete":"provider-model-add",p.id,id);ok++;}
      catch (_) {failed.push(id);}
    }
    return (remove?"已移除 ":"已添加 ")+ok+" 个，跳过 "+(ids.length-selected.length+skipped.length)+" 个"+(failed.length?"，失败："+failed.join("、"):"");
  });
}

async function recoveryHook(event) {
  try {
    if(await readOption("paused",false)) return;
    const topic=event?.eventPayload?.payload?.topic||event?.eventPayload?.trigger?.topic||event?.eventPayload?.topic;
    if(topic==="system.boot.completed") {
      if(await readOption("boot",false)) await ensureGateway();
    } else if(await readOption("recover",false) && await autoEnabled()) await ensureGateway();
    if(await readOption("quotaAlerts",false)) await checkQuota();
  }catch(e){console.warn("Magpie 后台检查："+safeDiagnostic(e.message));}
}
function quotaRows(report) {
  const rows=[];
  for(const q of report?.data||[]) {
    const title=safeDiagnostic(q.name||q.provider||"账户").slice(0,52);
    if(q.balance) rows.push({title,text:safeDiagnostic(q.balance)});
    for(const w of q.windows||[]) {
      const name=title+" · "+safeDiagnostic(w.name||"额度");
      if(w.unlimited || w.notReadSince || w.text) {
        rows.push({title:name,text:w.unlimited?"不限量":w.notReadSince?"等待更新":safeDiagnostic(w.display)});continue;
      }
      const left=Number.isFinite(w.remaining)?w.remaining:Number.isFinite(w.used)?100-w.used:null;
      if(left!==null) rows.push({title:name,left:Math.max(0,Math.min(100,left)),text:"剩余 "+Math.max(0,Math.min(100,left)).toFixed(1)+"%"});
    }
  }
  return rows;
}
async function checkQuota(){
  const then=await readOption("lastNotice",0);
  if(Date.now()-then<6*3600000)return;
  const report=await request({},"/magpie/quotas?kept=1&holds=0");
  const threshold=await readOption("lowQuota",20);
  const low=quotaRows(report).filter(r=>r.left!==undefined && r.left<=threshold);
  if(low.length) {
    await Tools.System.sendNotification(low.length+" 个额度窗口剩余不超过 "+threshold+"%","Magpie 额度提醒");
    await saveLocal(optionPath("lastNotice"),Date.now());
  }
}
async function accountData(device,action) {
  const config={apiEndpoint:device.url};
  if(action==="quota")return quotaRows(await request(config,"/magpie/quotas"));
  const r=await request(config,"/magpie/usage?period=7d");
  const series=(r.series||[]).slice(-7);
  const max=Math.max(1,...series.map(s=>(s.input||0)+(s.output||0)));
  return [{title:"近七天 · "+(r.calls||0)+" 次请求",text:"输入 "+(r.input||0)+" · 输出 "+(r.output||0)+" · 费用 $"+Number(r.cost||0).toFixed(3)},
    ...series.map(s=>({title:String(s.time||s.label).slice(0,10),text:((s.input||0)+(s.output||0))+" Tokens",ratio:((s.input||0)+(s.output||0))/max}))];
}
async function runProbe(device,id) {
  if(device.id)throw new Error("自定义网关请使用 OP 模型连接测试。");
  const start=Date.now();
  const result=await request({apiEndpoint:device.url},"/chat/completions",{model:id,messages:[{role:"user",content:"Reply OK"}],max_tokens:16,stream:false});
  if(!result.choices?.length)throw new Error("模型未返回有效响应。");
  return id+" · "+(Date.now()-start)+" ms · 输出 "+(result.usage?.completion_tokens??"—")+" Tokens";
}
async function remoteService(device,action) {
  const host=await deviceTools(device.node,45000);
  if(!await readOption("remoteControl",false)) throw new Error("请先在本机设备页开启远端服务控制。");
  return host.SoftwareSettings.exec(["plugin","exec","magpie","service",action]);
}
async function serviceCommand(action) {
  if(!await readOption("allowService",false)) throw new Error("请先在目标设备的 Magpie 设备页允许服务控制。");
  if(action==="status")return health();
  if(!["restart","stop","start"].includes(action)) throw new Error("服务操作无效。");
  if(action!=="start") {
    const stopped=await exclusive("service",()=>useGateway("maintenance",()=>stopManaged()));
    if(!stopped) throw new Error("没有插件管理的服务。");
    await saveLocal(optionPath("paused"),true);
    if(action==="stop")return "已停止";
    await Tools.System.sleep(800);lastStart=0;
  }
  await saveLocal(optionPath("paused"),false);
  return ensureGateway();
}
async function runLog() {
  const lines=[];
  for(const name of ["Operit Magpie Gateway","Operit Magpie Web"]) {
    const session=await runningSession(Tools,name);
    if(!session)continue;
    const screen=await Tools.System.terminal.screen(session.sessionId);
    lines.push(name+"\n"+safeDiagnostic(screen.content));
  }
  return lines.join("\n\n")||"没有正在运行的插件会话";
}

async function cancelCurrent(){
  const chatId=await currentChatId();
  if(!chatId)throw new Error("请在正在生成的会话中点击停止。");
  const tasks=await records(async db=>(await db?.get("activity"))?.value||[]);
  const active=tasks.filter(t=>t.mode==="chat" && t.chatId===chatId && t.until>Date.now());
  if(!active.length)throw new Error("当前会话没有 Magpie 请求。");
  if(active.length!==1)throw new Error("存在多个并发请求，请在 OP 对话页停止。");
  const state=await Tools.Chat.agentStatus(chatId);
  if(!state.isProcessing)return "当前会话已结束";
  await records(store=>store.put("cancel:"+active[0].id,true));
  const result=await Tools.Chat.cancel(chatId).catch(()=>null);
  if(!result?.cancelRequested)return "已请求停止接收。要终止生成，请点 OP 对话页的停止按钮。";
  return "已向 OP 提交停止请求";
}
async function localCommand(args,timeoutMs=20000) {
  const t=Tools.System.terminal;
  const result=await t.hiddenExec((await executable(t))+" "+args,{executorKey:"magpie-local",timeoutMs});
  if(result.timedOut || result.exitCode!==0) throw new Error("Magpie 操作未完成，请在服务页查看运行状态。");
  return result.output||"";
}
async function enableLocalKey() {
  await localCommand("lan localkey on");
  const status=await localCommand("lan localkey status");
  if(!/require a key on this computer:\s*on/i.test(status))throw new Error("请到 Magpie 网络设置核对本机密钥状态。");
  return "本机密钥已开启。请在 Magpie 连接页复制密钥，在 OP 供应商中选择网关密钥。";
}
async function cleanInstallation() {
  return exclusive("service",()=>useGateway("maintenance",async()=>{
    const t=Tools.System.terminal,info=await t.info();
    if(String(info.platform).toLowerCase()!=="android")throw new Error(androidHint);
    assetName(info.terminal);
    if((await health())!=="未连接" || await runningSession(Tools,"Operit Magpie Web") || await runningSession(Tools,"Operit Magpie Gateway"))
      throw new Error("请先停止本机服务。");
    const command='test -n "$HOME" && d="$HOME/.local/share/operit-magpie/bin" && test ! -L "$HOME/.local/share/operit-magpie" && test ! -L "$d" && rm -f -- "$d/magpie" "$d/magpie.operit-backup" "$d/magpie.operit-backup.tmp" "$d"/.download.*';
    const r=await t.run({command,sessionName:"Magpie Cleanup",waitMs:10000,...profile(info)});
    if(r.timedOut || r.exitCode!==0)throw new Error("清理未完成，请检查当前终端。");
    await setAuto(false);
    await saveLocal(optionPath("boot"),false);
    await saveLocal(optionPath("paused"),true);
  }));
}
const strategies={smart:"智能",order:"顺序",rotate:"轮询",fast:"速度优先",cheap:"成本优先",usage:"使用量优先"};
async function setRouting(group,strategy) {
  if(!/^group\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(group) || !Object.prototype.hasOwnProperty.call(strategies,strategy))
    throw new Error("请从管理页修改此路由组。");
  await localCommand("group set "+group.slice(6)+" routing="+strategy);
  return group+" · "+strategies[strategy];
}
async function memoryUsage() {
  const t=Tools.System.terminal;
  const info=await t.info();
  const win=String(info.platform).toLowerCase()==="windows";
  const cmd=win && info.terminalType==="powershell"?'(Get-Process -Name magpie -ErrorAction SilentlyContinue | Measure-Object -Property WorkingSet64 -Sum).Sum':
    'ps -eo comm,rss | awk \'$1=="magpie" {n+=$2} END {printf "%.0f",n*1024}\'';
  const r=await t.hiddenExec(cmd,{executorKey:"magpie-memory",timeoutMs:5000});
  const n=Number(r.output.trim());
  return r.exitCode===0 && n>0?"Magpie 进程共占用 "+(n/1048576).toFixed(1)+" MB":"当前终端未返回内存数据";
}
async function rememberUsage(p,result,elapsed,first) {
  if(!Tools.Files || !p.config.providerId)return;
  const output=result.usage?.output||0;
  const span=Math.max(0,elapsed-(first||0));
  const stats={input:result.usage?.input,output:result.usage?.output,elapsed,first,
    speed:span>=100 && output>1?Math.round((output-1)*1000/span):null};
  await saveLocal(optionPath("usage-"+encodeURIComponent(p.config.providerId)),{model:p.config.modelId,...stats});
}
function usageLabel(stats,model) {
  if(!stats || stats.model!==model.id)return "";
  const fields=[stats.first?"首字 "+stats.first+" ms":"","总耗时 "+stats.elapsed+" ms",
    stats.speed?"约 "+stats.speed+" Tokens/s":"",stats.output!=null?"输出 "+stats.output:""];
  if(stats.input!=null){
    fields.push("输入 "+stats.input);
    if(model.contextTokens){
      const used=stats.input+(stats.output||0);
      fields.push("上下文 "+Math.round(used/model.contextTokens*100)+"% · 剩余 "+Math.max(0,model.contextTokens-used));
      if(used>=model.contextTokens*0.9)fields.push("上下文即将用尽，请总结后继续。");
    }
  }
  return fields.filter(Boolean).join("\n");
}

function control(ctx) {
  const {UI}=ctx;
  const [prefs,setPrefs]=ctx.useState("prefs",{blocked:[],recent:[],aliases:{}});
  const [alias,setAlias]=ctx.useState("alias","");
  const [dialog,setDialog]=ctx.useState("confirmAction",null);
  const [batch,setBatch]=ctx.useState("batch",[]);
  const [chart,setChart]=ctx.useState("chart",[]);
  const [logs,setLogs]=ctx.useState("showLogs",false);
  const [logText,setLogText]=ctx.useState("logText","");
  const [batchMode,setBatchMode]=ctx.useState("batchMode",false);
  const [compact,setCompact]=ctx.useState("compact",false);
  const [currentUsage,setCurrentUsage]=ctx.useState("currentUsage","");
  const [specs,setSpecs]=ctx.useState("specs",[]);
  const [favorites,setFavorites]=ctx.useState("favorites",[]);
  const [page,setPage]=ctx.useState("page","模型");
  const [source,setSource]=ctx.useState("source","全部");
  const [prompt,setPrompt]=ctx.useState("prompt","");
  const [version,setVersion]=ctx.useState("version","");
  const [latency,setLatency]=ctx.useState("latency","");
  const [all,setAll]=ctx.useState("devices",[local]);
  const [active,setActive]=ctx.useState("active",local);
  const [models,setModels]=ctx.useState("models",[]);
  const [filter,setFilter]=ctx.useState("filter","");
  const [limit,setLimit]=ctx.useState("limit",30);
  const [status,setStatus]=ctx.useState("status","正在连接本机 Magpie…");
  const [busy,setBusy]=ctx.useState("busy",false);
  const [selected,setSelected]=ctx.useState("selected","");
  const [web,setWeb]=ctx.useState("web","");
  const [mobile,setMobile]=ctx.useState("mobile","");
  const [auto,setAutomatic]=ctx.useState("auto",false);
  const [countRemote,setCountRemote]=ctx.useState("countRemote",false);
  const [detail,setDetail]=ctx.useState("detail","");
  const lock=ctx.useRef("lock",false);
  const toggle=(text,key)=>UI.Row({fillMaxWidth:true,verticalAlignment:"center",spacing:8},[
    UI.Text({text,weight:1,style:"bodyMedium"}),
    UI.Switch({checked:!!prefs[key],enabled:!busy,onCheckedChange:v=>task("正在保存…",async()=>{
      await saveLocal(optionPath(key),v);setPrefs({...prefs,[key]:v});setStatus(text+(v?"已开启":"已关闭"));
    })})
  ]);
  const action=(text,fn)=>UI.TextButton({text,enabled:!busy,onClick:()=>task(text+"…",fn)});
  async function reloadPrefs(){
    const next={};
    for(const key of ["recent","aliases","blocked","recover","boot","chatImages","quotaAlerts","lowQuota","remoteControl","allowService"])
      next[key]=await readOption(key,null);
    setPrefs({...next,recent:boundedStrings(next.recent,20),blocked:boundedStrings(next.blocked),aliases:next.aliases||{}});
  }
  async function confirmAction(){
    const which=dialog;
    if(!which)return;
    setDialog(null);
    if(which.kind==="restore"){
      await exclusive("settings",()=>applySettings(which.data));await reloadPrefs();setFavorites(which.data.settings.favorites);
      setAutomatic(which.data.auto);setCountRemote(which.data.settings.gatewayCount);setStatus("设置已恢复，请刷新设备和模型。");
    } else if(which.kind==="remove"){
      const result=await bulkModels(active,which.ids,true);setBatch([]);setStatus(result);
    } else if(which.kind==="cleanup"){
      await cleanInstallation();setStatus("已移除插件安装的主程序，已保留 Magpie 账号和数据。");setAutomatic(false);
    } else if(which.kind==="probe"){
      setStatus(await runProbe(active,which.id));
    } else if(which.kind==="routing"){
      setStatus(await setRouting(which.id,which.strategy));
    } else if(which.kind==="localkey"){
      setStatus(await enableLocalKey());
    } else if(which.kind==="remote"){
      setStatus(String(await remoteService(active,which.action)));
    }
  }
  const [service,setService]=ctx.useState("serviceHealth","");
  if(typeof ctx.useEffect==="function") ctx.useEffect("serviceWatch",()=>{
    let disposed=false,timer;
    async function probe() {
      if(disposed) return;
      if(!lock.current) {
        const value=await health();
        if(!disposed && !lock.current) setService(value);
        if(logs && !disposed) {
          const msg=await runLog().catch(()=>"无法读取运行日志");
          if(!disposed)setLogText(msg);
        }
      }
      if(!disposed) timer=setTimeout(probe,logs?5000:20000);
    }
    if(page==="服务" && !active.id && !active.node && !web) timer=setTimeout(probe,logs?5000:20000);
    return ()=>{disposed=true;if(timer) clearTimeout(timer);};
  },[page,active.url,web!=="",logs]);
  async function task(message,fn) {
    if (lock.current) return;
    lock.current=true;
    setBusy(true);
    setStatus(message);
    try { await fn(); }
    catch(e) { setStatus(safeDiagnostic(e.message || e)||"操作失败，请检查网关和终端状态。"); }
    finally {lock.current=false;setBusy(false);}
  }
  async function refresh(device) {
    setBatch([]);setBatchMode(false);setDialog(null);setChart([]);setLogs(false);setLogText("");
    setAlias(prefs.aliases?.[device.node]||"");
    setActive(device);
    setPrompt("");
    setSelected("");
    setService("");
    setLimit(30);
    setDetail("");
    setModels([]);
    setFilter("");
    if (!device.online) {setStatus("设备离线，请在空间中重新连接。");return;}
    setSpecs([]);setSource("全部");setLatency("");setVersion("");setCurrentUsage("");
    if(device.node && (await readOption("blocked",[])||[]).includes(device.node)){setStatus("此设备已停用");return;}
    const begin=Date.now();
    let ids;
    if(!device.id) {
      try {
        const result=await listModels({eventPayload:{config:{apiEndpoint:device.url}}});
        setSpecs(result.models);
        ids=result.models.map(m=>m.id);
      } catch (e) {
        if(!/401|403/.test(e.message)) throw e;
        ids=await inventory(device);
      }
    } else ids=await inventory(device);
    setLatency((Date.now()-begin)+" ms");
    setModels(ids);
    try {
      const profile=await findProfile(device);
      if(profile) {
        const current=await core("model","show");
        const id=typeof current==="string"?current.split(/\r?\n/)[0]:null;
        const chosen=ids.find(x=>id==="Model "+profile.id+":"+x ||
          (current.providerId===profile.id && current.modelId===x));
        if(chosen) {
          setSelected(device.url+"#"+chosen);
          const stats=await readOption("usage-"+encodeURIComponent(profile.id),null);
          if(stats?.model===chosen) {
            const m=await core("model","profile-show",profile.id,chosen);
            const spec=savedSpec(m);
            spec.contextTokens=m.contextOverride?.maxContextTokens||spec.contextTokens;
            setCurrentUsage(usageLabel(stats,spec));
          }
        }
      }
    } catch (_) {}
    setStatus(ids.length ? "网关已连接 · "+ids.length+" 个模型和路由组" : "尚无模型。请打开控制台添加供应商。");
  }
  async function load() {
    await task("正在查找空间设备…",async()=>{
      let list=[local],warning="";
      try {await reloadPrefs();}catch(_){warning=" · 无法读取设置";}
      try {
        const file=ToolPkg.getLocalDataDir()+"/favorites.json";
        if((await Tools.Files.exists(file)).exists) setFavorites(JSON.parse((await Tools.Files.read(file)).content));
      } catch (_) {warning=" · 收藏读取失败";}
      try {setAutomatic(await autoEnabled());setCountRemote(!!await readOption("gatewayCount",false));} catch (_) {warning=" · 设置读取失败";}
      try {
        const info=await Tools.System.terminal.info();
        if (String(info.platform).toLowerCase()==="android") setMobile(info.terminal || "unknown");
      } catch (_) { setMobile(""); }
      try { list=await devices(); } catch(e) {warning=" · 暂时无法读取空间设备";}
      const extras=(await profiles()).filter(p=>p.endpoint && !p.endpoint.startsWith(nodePrefix) && p.endpoint!==endpoint);
      list.push(...extras.map(p=>({id:p.id,url:p.endpoint,name:"自定义 · "+p.name,online:true,node:""})));
      setAll(list);
      const next=list.find(d=>d.url===active.url && d.id===active.id);
      if (!next) {setModels([]);setSpecs([]);setDetail("");setPrompt("");setLatency("");setVersion("");setSelected("");setActive({...active,online:false});setStatus("原设备已不可用，请重新选择。");return;}
      try {await refresh(next);}
      catch(e) {setStatus((next.node?"请检查远端网关和空间执行权限。":"尚未连接，请先打开 Magpie。")+warning);}
    });
  }
  if (web) return UI.Column({fillMaxSize:true,spacing:6},[
    UI.TextButton({text:"返回模型与设备",onClick:()=>{setWeb("");}}),
    UI.WebView({key:"magpie-console",weight:1,fillMaxWidth:true,url:web,javaScriptEnabled:true,
      domStorageEnabled:true,allowFileAccess:false,allowContentAccess:false})
  ]);
  const children=[
    UI.Row({fillMaxWidth:true,verticalAlignment:"center"},[
      UI.Text({text:"Magpie",style:"headlineMedium",weight:1}),
      UI.TextButton({text:compact?"舒展":"紧凑",onClick:()=>setCompact(!compact)})
    ]),
    UI.FlowRow({spacing:6},["模型","服务","设备","账户"].map(label=>UI.FilledTonalButton({
      text:(page===label?"● ":"")+label,onClick:()=>{
        setPage(label);setDetail("");setChart([]);setDialog(null);setLogs(false);
        if(label==="服务" && !active.node && !active.id) return task("检查本机服务…",async()=>{
          const value=await health();setService(value);
          if(!version) setVersion(await versionAction());
          setStatus("服务状态已更新");
        });
      },enabled:!busy
    }))),
    UI.Text({text:"网关设备",style:"titleMedium"}),
    UI.FlowRow({spacing:8},all.map(d=>UI.FilledTonalButton({
      key:d.id||d.url,enabled:!busy && d.online,
      text:(d.url===active.url?"✓  ":"")+d.name+(d.online?"":" · 离线"),
      onClick:()=>task("正在连接 "+d.name+"…",()=>refresh(d))
    }))),
    UI.Card({fillMaxWidth:true},[UI.Column({padding:16,spacing:10},[
      UI.Text({text:active.name+(latency?" · "+latency:""),style:"titleLarge"}),
      UI.Text({text:status,style:"bodyMedium"}),
      ...(page==="模型" && currentUsage?[UI.Text({text:currentUsage,style:"bodyMedium"})]:[]),
      ...(dialog?[UI.Card({fillMaxWidth:true},[UI.Column({padding:12,spacing:8},[
        UI.Text({text:dialog.message,style:"bodyLarge"}),
        UI.FlowRow({spacing:12},[...(dialog.kind==="route"?Object.keys(strategies).map(strategy=>action(strategies[strategy],async()=>{
          setDialog({kind:"routing",id:dialog.id,strategy,message:"确认将 "+dialog.id+" 改为"+strategies[strategy]+"？"});
        })):[action("确认",confirmAction)]),UI.TextButton({text:"取消",onClick:()=>{setDialog(null);setStatus("已取消");}})])
      ])])]:[]),
      ...(page==="设备"?[
        toggle("允许控制其他设备的网关","remoteControl"),
        toggle("允许配对设备控制本机网关","allowService"),
        ...(active.node?[
          UI.TextField({label:"设备别名",value:alias,onValueChange:setAlias,singleLine:true,fillMaxWidth:true}),
          UI.FlowRow({spacing:6},[
            action("保存别名",async()=>{
              const aliases={...prefs.aliases,[active.node]:alias.trim().slice(0,32)};
              await saveLocal(optionPath("aliases"),aliases);setPrefs({...prefs,aliases});
              const next=await devices(),chosen=next.find(d=>d.node===active.node);
              if(chosen){setAll([...next,...all.filter(d=>d.id)]);setActive(chosen);}
              setStatus("已保存别名");
            }),
            action(prefs.blocked.includes(active.node)?"恢复此设备":"停用此设备",async()=>{
              const off=prefs.blocked.includes(active.node);
              const blocked=off?prefs.blocked.filter(x=>x!==active.node):[...prefs.blocked,active.node];
              await saveLocal(optionPath("blocked"),blocked);setPrefs({...prefs,blocked});setModels([]);setSpecs([]);
              setStatus(off?"已恢复，请刷新模型":"本机已停止向此设备发起新请求");
            }),
            ...(prefs.remoteControl && !prefs.blocked.includes(active.node)?["restart","stop"].map((op,i)=>action(i?"停止远端":"重启远端",async()=>{
              setDialog({kind:"remote",action:op,message:"确认"+(i?"停止":"重启")+" "+active.name+" 上的 Magpie？"});
            })):[])
          ])
        ]:[])
      ]:[]),
      ...(page==="服务" && !active.node && !active.id?[
        UI.Text({text:[version||"本机服务",service].filter(Boolean).join(" · "),style:"titleMedium"}),
        toggle("随系统启动通知恢复网关","boot"),
        toggle("网关异常恢复与网络重连","recover"),
        toggle("读取当前聊天提交的图片","chatImages"),
        UI.FlowRow({spacing:6},[
          action(logs?"收起日志":"运行日志",async()=>{if(!logs)setLogText(await runLog());setLogs(!logs);setStatus(logs?"已收起":"运行日志");}),
          action("停止接收回复",async()=>setStatus(await cancelCurrent())),
          action("内存占用",async()=>setStatus(await memoryUsage())),
          action("导出设置",async()=>setStatus(await exportSettings(ctx))),
          action("导入设置",async()=>{
            const data=await importSettings(ctx);
            if(!data){setStatus("已取消");return;}
            setDialog({kind:"restore",data,message:"覆盖本机插件设置？自启"+(data.auto?"开启":"关闭")+"，网关计数"+(data.settings.gatewayCount?"开启":"关闭")+"，聊天图片"+(data.settings.chatImages?"开启":"关闭")+"。"});
          }),
          action("撤销上次导入",async()=>{
            const old=await readOption("beforeImport",null);
            if(!old)throw new Error("未找到导入前的备份。");
            setDialog({kind:"restore",data:{settings:normalizeSettings(old),auto:!!old.auto},message:"恢复上次导入前的设置？"});
          }),
          ...(mobile?[action("移除主程序",async()=>setDialog({kind:"cleanup",message:"仅移除本插件在当前终端安装的 Magpie 程序和下载缓存，保留账户及配置。请先停止服务。"}))]:[]),
          action("启用本机密钥",async()=>setDialog({kind:"localkey",message:"Magpie 将生成本机密钥并更新关联客户端。现有免密连接会失效，需在 OP 供应商中配置网关密钥。"}))
        ]),
        ...(logs?[UI.Text({text:logText,style:"bodyMedium"})]:[]),
        UI.FlowRow({spacing:6},["启动","停止","重启"].map(label=>UI.FilledTonalButton({text:label,enabled:!busy,
          onClick:()=>task(label+"中…",async()=>{
            const start=Date.now();
            if(label!=="启动") {
              const count=await exclusive("service",()=>useGateway("maintenance",()=>stopManaged()));
              lastStart=0;
              if(label==="停止"){await saveLocal(optionPath("paused"),true);setStatus(count?"已停止，手动启动后恢复自启":"没有插件启动的服务");setService(await health());setLatency("");return;}
              await Tools.System.sleep(600);
            }
            await saveLocal(optionPath("paused"),false);
            const result=await ensureGateway();setService(result);setStatus("耗时 "+(Date.now()-start)+" ms");
          })}))),
        UI.Row({fillMaxWidth:true,verticalAlignment:"center",spacing:10},[
          UI.Text({text:"随 Operit 启动网关",style:"titleMedium",weight:1}),
          UI.Switch({checked:auto,enabled:!busy,onCheckedChange:value=>task("保存自启设置…",async()=>{
            await setAuto(value);setAutomatic(value);await saveLocal(optionPath("paused"),false);
            setStatus(value?"已开启自启 · "+await ensureGateway():"已关闭自启");
          })})
        ]),
        UI.FlowRow({spacing:8},[
          UI.TextButton({text:"检查主程序版本",enabled:!busy,onClick:()=>task("正在检查版本…",async()=>{const v=await versionAction();setVersion(v);setStatus("版本已读取");})}),
          UI.TextButton({text:"更新 Magpie 主程序",enabled:!busy,onClick:()=>task("正在执行 Magpie 官方更新…",async()=>{
            const v=await exclusive("service",()=>useGateway("maintenance",()=>versionAction(true)));setVersion(v);setStatus(await health());
          })})
        ])
      ]:[]),
      ...(page==="服务"?[UI.Row({fillMaxWidth:true,verticalAlignment:"center",spacing:10},[
        UI.Text({text:"将对话发送到网关统计 Token",weight:1,style:"titleMedium"}),
        UI.Switch({checked:countRemote,enabled:!busy,onCheckedChange:value=>task("保存计数设置…",async()=>{
          await saveLocal(optionPath("gatewayCount"),value);setCountRemote(value);setStatus(value?"本机所有网关使用远程计数":"已切换到本地估算");
        })})
      ])]:[]),
      ...(mobile && !active.node && !active.id?[
        UI.Button({text:"安装或打开 Magpie",enabled:!busy,
          onClick:()=>task("正在检查终端…",async()=>{setWeb(await exclusive("service",()=>installAndroid(setStatus)));await saveLocal(optionPath("paused"),false);setStatus("已打开本机服务。");})})
      ]:[]),
      ...(page==="账户" && !active.node && !active.id?[
        UI.FlowRow({spacing:6},[
          action("供应商",async()=>{setChart([]);setDetail(safeDiagnostic(await localCommand("providers"))||"暂无供应商");setStatus("供应商列表");}),
          action("授权设备",async()=>{setChart([]);setDetail((await devices()).filter(d=>d.node).map(d=>d.name+(prefs.blocked.includes(d.node)?" · 停用":" · 允许")).join("\n")||"暂无空间设备");setStatus("本机设备访问设置");})
        ]),
        toggle("本机额度不足时通知","quotaAlerts"),
        UI.FlowRow({spacing:6},[10,20,30].map(n=>action(((prefs.lowQuota||20)===n?"✓ ":"")+"剩余 "+n+"%",async()=>{
          await saveLocal(optionPath("lowQuota"),n);setPrefs({...prefs,lowQuota:n});setStatus("提醒阈值已设置");
        })))
      ]:[]),
      UI.FlowRow({spacing:8},[
        ...(!mobile && !active.node && !active.id?[UI.Button({text:"打开 Magpie 控制台",enabled:!busy,
          onClick:()=>task("正在打开管理页面…",async()=>{setWeb(await exclusive("service",()=>launch(active,true)));await saveLocal(optionPath("paused"),false);setStatus("返回后可刷新模型列表。");})})]:[]),
        ...(!active.id && (!mobile || active.node)?[UI.FilledTonalButton({text:active.node?"启动远端网关":"启动网关",enabled:!busy && active.online,
          onClick:()=>task("正在启动 Magpie…",async()=>{
            if(active.node) await remoteService(active,"start");
            else {await saveLocal(optionPath("paused"),false);await launch(active,false);}
            await refresh(active);
          })})]:[]),
        UI.TextButton({text:"刷新设备和模型",enabled:!busy,onClick:load}),
        ...(page==="设备" && !active.id?[UI.TextButton({text:"复制诊断",enabled:!busy,onClick:()=>task("生成诊断…",async()=>{
          const host=active.node?await deviceTools(active.node):Tools;
          const info=await host.System.terminal.info();
          const msg=["Magpie 插件 "+pluginVersion,active.node?"空间设备":"本机",info.platform,info.terminal,await health(host),"模型数 "+models.length].join("\n");
          await Tools.System.setClipboardText(safeDiagnostic(msg));setStatus("已复制诊断信息");
        })}),UI.TextButton({text:"连接诊断",enabled:!busy,onClick:()=>task("诊断中…",async()=>{
          const host=active.node?await deviceTools(active.node):Tools;
          const result=await health(host);
          const info=await host.System.terminal.info();
          setStatus(result);setDetail([active.name,info.platform,info.terminal,active.node||"127.0.0.1:3425"].join("\n"));
        })})]:[]),
        ...(page==="模型"?[UI.FilledTonalButton({text:"同步全部模型及参数",enabled:!busy && active.online,
          onClick:()=>task("正在同步模型参数…",async()=>{
            const message=await syncModels(active);
            await refresh(active);
            setStatus(message);
          })})]:[]),
        ...(page==="账户" && !active.id?["路由组详情","查看额度","使用统计"].map((label,i)=>UI.TextButton({text:label,enabled:!busy && active.online,
          onClick:()=>task("正在读取"+label+"…",async()=>{
            const op=["groups","quota","usage"][i];setChart([]);setDetail("");
            if(i===0)setDetail(await inspectGateway(active,op));
            else {
              try {
                const rows=await accountData(active,op);setChart(rows);
                if(!rows.length)setDetail("暂无额度数据");
              } catch (_) {setDetail(await inspectGateway(active,op));}
            }
            setStatus(active.name+" · "+label);
          })})):[])
      ])
    ])]),
    ...chart.map((row,i)=>UI.Card({key:"usage-"+i,fillMaxWidth:true},[UI.Column({padding:12,spacing:6},[
      UI.Text({text:row.title,style:"titleMedium"}),UI.Text({text:(row.left<=(prefs.lowQuota||20)?"额度偏低 · ":"")+row.text}),
      ...(row.left!==undefined || row.ratio!==undefined?[UI.LinearProgressIndicator({progress:row.left!==undefined?row.left/100:row.ratio,fillMaxWidth:true})]:[])
    ])])),
    ...(detail?[UI.Text({text:detail,style:"bodyMedium"}),UI.TextButton({text:"收起详情",onClick:()=>setDetail("")})]:[]),
    ...(page==="账户" && active.id?[UI.Text({text:"请在该网关的 Magpie 控制台查看账户信息。"})]:[]),
    ...(page==="模型"?[UI.Text({text:"聊天模型 · "+models.length,style:"titleMedium"}),
    UI.FlowRow({spacing:6},[...new Set(["全部","收藏","最近",...models.map(id=>id.split("/")[0])])].map(name=>
      UI.TextButton({text:(source===name?"✓ ":"")+name,onClick:()=>{setSource(name);setLimit(30);}}))),
    UI.TextField({value:filter,label:"搜索模型或路由组",singleLine:true,fillMaxWidth:true,onValueChange:v=>{setFilter(v);setLimit(30);}})
    ]:[])
  ];
  const layout={key:"magpie-home",fillMaxSize:true,padding:compact?10:18,spacing:compact?6:12,onLoad:load};
  if(page!=="模型") return UI.LazyColumn(layout,children);
  const visible=models.filter(id=>(source==="全部" || (source==="最近"?prefs.recent.includes(active.url+"#"+id):source==="收藏"?favorites.includes(active.url+"#"+id):id.split("/")[0]===source)) && id.toLowerCase().includes(filter.trim().toLowerCase()));
  children.push(UI.FlowRow({spacing:6},[
    UI.TextButton({text:batchMode?"退出多选":"批量管理",onClick:()=>{setBatchMode(!batchMode);setBatch([]);setDialog(null);}}),
    ...(batchMode?[
      action("全选当前页",async()=>{setBatch(visible.slice(0,limit));setStatus("已选择当前页");}),
      action("添加 "+batch.length,async()=>{setStatus(await bulkModels(active,batch,false));setBatch([]);}),
      action("移除 "+batch.length,async()=>{
        if(!batch.length) throw new Error("请先选择要移除的模型。");
        setDialog({kind:"remove",ids:batch.slice(),message:"从 OP 移除 "+batch.length+" 个模型及其自定义设置？当前聊天模型将跳过。\n"+batch.join("、")});
      })
    ]:[])
  ]));
  if(specs.some(m=>m.capabilities.imageInput))children.push(UI.TextField({label:"图片问题",value:prompt,onValueChange:setPrompt,fillMaxWidth:true}));
  if (!visible.length && models.length) children.push(UI.Text({text:"没有匹配的模型。"}));
  const byId=new Map(specs.map(m=>[m.id,m]));
  const rank=id=>selected===active.url+"#"+id?0:favorites.includes(active.url+"#"+id)?1:2;
  visible.sort((a,b)=>source==="最近"?prefs.recent.indexOf(active.url+"#"+a)-prefs.recent.indexOf(active.url+"#"+b):rank(a)-rank(b));
  for (const id of visible.slice(0,limit)) {
    const chosen=selected===active.url+"#"+id;
    const spec=byId.get(id);
    const fav=active.url+"#"+id;
    children.push(UI.Row({key:"model-"+id,fillMaxWidth:true,spacing:8,verticalAlignment:"center"},[
      UI.Text({text:id.startsWith("group/")?"路由组 · "+id.slice(6):id,style:"titleMedium",weight:1}),
      batchMode?UI.TextButton({text:batch.includes(id)?"✓ 已选":"选择",enabled:!busy,onClick:()=>{setDialog(null);setBatch(batch.includes(id)?batch.filter(x=>x!==id):[...batch,id]);}}):UI.TextButton({text:chosen?"已选用":"设为聊天模型",enabled:!busy,
        onClick:()=>task("正在配置供应商…",async()=>{
          setStatus(await choose(active,id));setSelected(active.url+"#"+id);setCurrentUsage("");await reloadPrefs();
        })})
    ]));
    children.push(UI.FlowRow({key:"actions-"+id,spacing:6},[
      ...(!active.id?[action("测速",async()=>setDialog({kind:"probe",id,message:"向 "+active.name+" 的 "+id+" 发送一次短请求，会使用模型额度。"}))]:[]),
      ...(id.startsWith("group/") && !active.node && !active.id?[action("路由策略",async()=>{setDialog({kind:"route",id,message:"切换 "+id+" 的路由策略"});setStatus("请选择路由策略");})]:[]),
      UI.TextButton({text:favorites.includes(fav)?"★ 已收藏":"☆ 收藏",enabled:!busy,onClick:()=>task("保存收藏…",async()=>{
        const next=favorites.includes(fav)?favorites.filter(x=>x!==fav):[...favorites,fav];
        await saveLocal(ToolPkg.getLocalDataDir()+"/favorites.json",next);setFavorites(next);setStatus("收藏已更新");
      })}),
      UI.TextButton({text:"参数",onClick:()=>task("读取模型参数…",async()=>{
        let value=spec;
        const profile=await findProfile(active);
        if(profile) {
          const m=await core("model","profile-show",profile.id,id).catch(()=>null);
          if(m?.id===id) {
            const saved=savedSpec(m);
            value=value?{...saved,...value}:saved;
            value.contextTokens=m.contextOverride?.maxContextTokens||value.contextTokens;
          }
        }
        const stats=profile?await readOption("usage-"+encodeURIComponent(profile.id),null):null;
        const summary=usageLabel(stats,value||{id});
        setDetail([value?describeModel(value):id,summary].filter(Boolean).join("\n"));setStatus("模型参数");
      })}),
      UI.TextButton({text:"刷新参数",enabled:!busy,onClick:()=>task("正在刷新 "+id,async()=>{
        const message=await syncModels(active,id);
        await refresh(active);setStatus(message);
      })}),
      ...(spec?.capabilities.imageInput?[UI.TextButton({text:"选择图片识别",enabled:!busy,onClick:()=>task("正在识别图片…",async()=>{
        setDetail(await previewImage(ctx,active,id,prompt));setStatus("图片处理完成");
      })})]:[])
    ]));
  }
  if(visible.length>limit) children.push(UI.TextButton({text:"继续显示 · 剩余 "+(visible.length-limit),onClick:()=>setLimit(limit+30)}));
  return UI.LazyColumn(layout,children);
}
