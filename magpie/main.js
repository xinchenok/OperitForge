"use strict";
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
  const peer=(await devices()).find(d=>d.node===id && id);
  if (!peer || !peer.online) throw new Error("空间设备已离线或不在当前空间，请重新选择。");
  try {return Tools.device(id,{timeoutMs});}
  catch (_) {throw new Error("空间设备无法连接，请检查 Link 和执行权限。");}
}

async function request(config, path, data) {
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
  const options = {url, headers, method:data ? "POST" : "GET", follow_redirects:false, responseType:"text"};
  if (data) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  let response;
  const host = node ? await deviceTools(node,data ? 180000 : 15000) : Tools;
  try {
    response = await host.Net.http(options);
  } catch (error) {
    if (node) throw new Error("空间设备请求失败，请检查设备在线状态、执行权限及远端 Magpie。");
    throw new Error("无法连接 Magpie。请检查服务、端口和运行 Operit Core 的设备能否访问该地址。");
  }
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

function tokens(...values) {
  for (const value of values) {
    if (typeof value!=="number" && typeof value!=="string") continue;
    const match=/^(\d+(?:\.\d+)?)\s*([km]?)$/i.exec(String(value).trim());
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
    capabilities:{imageInput:false,toolCall:false}};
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
  return {models};
}

async function testConnection(event) {
  try {
    const {models} = await listModels(event);
    return {success:true, message:models.length ? "网关已连接，可见模型及路由组共 " + models.length + " 个。" :
      "网关已连接，尚未发现模型。请在 Magpie 配置供应商或检查密钥权限。"};
  } catch (e) { return {success:false, error:e.message}; }
}

function history(turns) {
  const roles = {SYSTEM:"system", SUMMARY:"system", USER:"user", ASSISTANT:"assistant",
    TOOL_CALL:"assistant", TOOL_RESULT:"user", SWITCH:"system"};
  const messages = [];
  for (const t of turns || []) {
    const kind = String(t.kind).toUpperCase();
    if (typeof t.content !== "string" || !t.content.trim()) continue;
    const prefix = kind === "TOOL_RESULT" ? "[工具结果 " + (t.toolName || "") + "]\n" : "";
    messages.push({role:roles[kind] || "user", content:prefix + t.content});
  }
  return messages;
}

async function sendMessage({eventPayload:p}) {
  const model = (p.config.modelId || p.config.modelName || "").trim();
  if (!model) throw new Error("请先选择 Magpie 模型或填写 group/组名。");
  const messages = history(p.chatHistory);
  if (!messages.length) throw new Error("未收到可发送的文本。");
  const body = {model, messages, stream:false};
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
  const r = await request(p.config, "/chat/completions", body);
  const choice = r.choices && r.choices[0];
  const content = choice && choice.message && choice.message.content;
  const text = Array.isArray(content) ? content.map(x => x && x.text || "").join("") : content;
  if (typeof text !== "string" || !text.trim()) throw new Error("模型未返回文本，请检查模型能力和输出长度限制。");
  const result = {text};
  if (r.usage) {
    const u = r.usage;
    result.usage = {};
    for (const [key,value] of [["input",u.prompt_tokens],["output",u.completion_tokens],
      ["cachedInput",u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens]]) {
      if (Number.isFinite(value) && value >= 0) result.usage[key] = value;
    }
  }
  return result;
}

function calculateInputTokens({eventPayload:p}) {
  let tokens = 0;
  for (const {content} of history(p.chatHistory)) {
    const ascii = content.replace(/[^\x00-\x7f]/g,"").length;
    tokens += 4 + Math.ceil(ascii / 4) + content.length - ascii;
  }
  return {tokens};
}

exports.listModels = listModels;
exports.testConnection = testConnection;
exports.sendMessage = sendMessage;
exports.calculateInputTokens = calculateInputTokens;
exports.control = control;
exports.command = command;
exports.startOnOpen = startOnOpen;
exports.registerToolPkg = function registerToolPkg() {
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
    usage:"/magpie [devices | list | sync | use <model> | version | autostart <on|off|status>] [device-id]", function:command});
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
  if (!graph || !Array.isArray(graph.devices)) throw new Error("无法读取空间设备，请检查 Operit Link。");
  return [local, ...graph.devices.filter(d=>typeof d.deviceId==="string" && /^[a-zA-Z0-9_:-][a-zA-Z0-9_.:-]*$/.test(d.deviceId) && d.deviceId !== graph.currentDeviceId)
    .map(d=>({node:d.deviceId,name:"空间 · "+String(d.deviceName || d.deviceId).replace(/[\x00-\x1f|\u202a-\u202e\u2066-\u2069]/g," ").slice(0,48)+" · "+d.deviceId.slice(-6),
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

async function syncModels(device) {
  const p=await findProfile(device);
  if (!p) throw new Error("请先选用一个模型，创建 Magpie 供应商。");
  const info=await core("model","provider-show",p.id);
  const saved=typeof info==="string"?info.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>s.slice(2).trim()):info.models.map(m=>m.id);
  const ids=await inventory(device);
  const live=new Set(ids);
  const missing=saved.filter(id=>!live.has(id));
  if (!live.size || missing.length) throw new Error("网关列表不完整，已保留原配置。缺少："+(missing.slice(0,3).join("、")||"全部模型"));
  await core("model","provider-model-sync",p.id);
  return "已同步 "+live.size+" 个模型和路由组，保留手动设置。";
}

async function choose(device,model) {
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
  return "已将聊天模型切换为 "+device.name+" · "+model;
}

async function command({eventPayload:{args=[]}}) {
  const [op="list",arg,node]=args;
  if (op==="version") {
    const message=await versionAction();
    return {stdout:message+"\n",json:{message}};
  }
  if (op==="autostart") {
    if (arg==="on" || arg==="off") await setAuto(arg==="on");
    else if (arg && arg!=="status") throw new Error("用法：/magpie autostart on、off 或 status");
    const enabled=await autoEnabled();
    return {stdout:"Magpie 随 Operit 启动："+(enabled?"已开启":"已关闭")+"\n",json:{enabled}};
  }
  if (op==="devices") {
    const list=await devices();
    return {stdout:list.map(d=>d.name+" · "+(d.node||"local")+" · "+(d.online?"在线":"离线")).join("\n")+"\n",json:list};
  }
  const id=op==="use"?node:arg;
  const device=!id || id==="local"?local:(await devices()).find(d=>d.node===id);
  if (!device || !device.online) throw new Error("设备离线或不在当前空间。");
  if (op==="sync") {
    const message=await syncModels(device);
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
  return {tag:data.tag_name,digests:{[name]:asset.digest.slice(7)}};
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
    'f=$(mktemp "$d/.download.XXXXXX") || exit 42',
    "trap 'rm -f -- \"$f\"' EXIT",
    'url='+url,
    'if command -v curl >/dev/null; then curl -fLsS --connect-timeout 15 --retry 2 --max-time 180 -o "$f" "$url" || exit 45',
    'elif command -v wget >/dev/null; then wget -T 60 -t 2 -O "$f" "$url" || exit 45',
    'else exit 44; fi',
    'valid "$f" || exit 46',
    'test ! -s "$d/magpie" || exit 0',
    'chmod 700 "$f" && mv -f "$f" "$d/magpie" || exit 42',
    ')'
  ].join("\n");
}

function safeDiagnostic(raw) {
  return String(raw || "").replace(/\x1b\[[0-9;]*[a-zA-Z]/g,"")
    .split(/\r?\n/).filter(s=>s.trim() && !/https?:|[?#]k=|token|secret|password|authorization|api.?key|magpie_web_key|cookie/i.test(s))
    .map(s=>s.replace(/[a-zA-Z0-9_.~-]{24,}/g,"[已隐藏]")).slice(-6).join("\n").trim().slice(-450);
}
function failure(stage,r,kind) {
  const code=Number(r.exitCode);
  const errors={41:"仅支持 ARM64 安卓手机。",42:"检查终端主目录权限、mktemp 和剩余空间。",
    43:"终端缺少 sha256sum，请安装 coreutils。",44:"终端缺少 curl 或 wget。",
    45:"GitHub 下载失败，请检查网络后重试。",46:"SHA-256 校验失败，未安装。",
    126:"文件不可执行，请检查终端的执行权限或换用 Termux。",
    127:"未找到可执行文件或运行环境不匹配。",137:"进程被系统终止，请检查可用内存和后台限制。"};
  const detail=safeDiagnostic(r.output);
  return new Error(stage+" · "+kind+" · 退出码 "+code+"\n"+(errors[code]||"请查看终端的运行记录。")+(detail?"\n"+detail:""));
}

async function runningSession(host,name,info) {
  try {
    const raw=await host.SoftwareSettings.exec(["terminal","sessions"]);
    const list=typeof raw==="string"?JSON.parse(raw):raw;
    return list.find(s=>s.commandRunning && (!info || !s.terminal || s.terminal===info.terminal) &&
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
let starting;
async function ensureGateway() {
  if (await runningSession(Tools,"Operit Magpie Gateway") || await runningSession(Tools,"Operit Magpie Web")) return "已在运行";
  try {
    const r=await Tools.Net.http({url:endpoint+"/models",method:"GET",connect_timeout:1,read_timeout:2,follow_redirects:false});
    if (Number(r.statusCode)>0) return "本机端口已在使用";
  } catch (_) { /* 本机没有运行中的网关。 */ }
  const t=Tools.System.terminal;
  const info=await t.info();
  const mobile=String(info.platform).toLowerCase()==="android";
  if (mobile) assetName(info.terminal);
  const command=mobile?findExe+'exec "$bin" serve':"magpie serve";
  const r=await t.run({sessionName:"Operit Magpie Gateway",command,waitMs:1200,...profile(info)});
  if (!r.timedOut && r.exitCode===47) return "尚未安装，请先点「安装或打开 Magpie」";
  if (!r.timedOut && r.exitCode!==0) throw failure("自启失败",r,info.terminal);
  return "已启动本机网关";
}
async function startOnOpen() {
  if (starting) return starting;
  starting=(async()=>{
    try {
      if (await autoEnabled()) await ensureGateway();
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
  let r=await t.run({sessionName:"Operit Magpie "+(update?"Update":"Version"),
    command:prefix+(update?" update":" --version"),waitMs:3000,...profile(info)});
  const sid=r.sessionId;
  for (let i=0;r.timedOut && i<(update?120:3);i++) r=await t.wait(sid,5000);
  if (r.timedOut) return "任务仍在运行，可在 Operit 终端查看进度。";
  if (r.exitCode===47) return "本机还没有 Magpie，请先安装。";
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
  const run=command=>t.run({sessionName,command,waitMs:1800,...profile(info)});
  let r=old?{sessionId:old.sessionId,timedOut:true}:await run(findExe+'echo MAGPIE_READY && exec "$bin"'+webArgs);
  if (!r.timedOut && r.exitCode===47) {
    notify("未找到本机程序，正在查询最新正式版…");
    let release;
    try {release=await latestRelease(info.terminal);}
    catch (_) {release=fallbackRelease;notify("无法查询最新版，改用已核验的 "+release.tag);}
    r=await run(mobileInstaller(info.terminal)+' && echo MAGPIE_READY && exec '+managedExe+webArgs);
  }
  const sid=r.sessionId;
  let ready=false;
  for (let n=0;n<120;n++) {
    let screen={};
    if (r.timedOut) {
      try {screen=await t.screen(sid);} catch (_) { /* 已结束时读取最终回执。 */ }
    }
    const output=[r.output,screen.content].filter(Boolean).join("\n");
    ready=ready || output.includes("MAGPIE_READY");
    if (!r.timedOut) throw failure(ready?"启动失败":"安装失败",{...r,output},info.terminal);
    const link=consoleLink(r.output) || consoleLink(screen.content);
    if(link && screen.commandRunning!==false) return link;
    notify(ready?"已校验，正在启动本机管理页…":"正在下载或校验 Magpie · "+(n*5+2)+" 秒");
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
  let session=await runningSession(host,name);
  if (!session) session=await terminal.create(name);
  const sid=session.sessionId;
  let screen=await terminal.screen(sid);
  let receipt;
  if (!screen.commandRunning) {
    const exe=await executable(terminal);
    receipt=await terminal.exec(sid,exe+(web?" web --addr 127.0.0.1:3430 --no-open":" serve"),2400);
    if (!receipt.timedOut && receipt.exitCode!==0)
      throw failure("启动失败",receipt,session.terminal || "终端");
  }
  if (!web) return "";
  for (let n=0;n<25;n++) {
    screen=await terminal.screen(sid);
    const url=consoleLink(screen.content) || consoleLink(receipt && receipt.output);
    if (url) return url;
    if (!screen.commandRunning) break;
    await new Promise(resolve=>setTimeout(resolve,350));
  }
  throw new Error("未取得管理链接，请检查 Magpie Web 终端或 3430 端口是否被占用。");
}

async function inspectGateway(device,action) {
  const host=device.node?await deviceTools(device.node,30000):Tools;
  const terminal=host.System.terminal;
  const receipt=await terminal.hiddenExec((await executable(terminal))+(action==="quota"?" quota":" groups"),
    {executorKey:"magpie-inspect",timeoutMs:20000});
  if (receipt.timedOut || receipt.exitCode!==0) throw new Error("未能读取网关信息，请检查目标设备的终端与 Magpie 安装。");
  return receipt.output.replace(/\x1b\[[0-9;]*m/g,"").trim() || "暂无数据";
}

function control(ctx) {
  const {UI}=ctx;
  const [all,setAll]=ctx.useState("devices",[local]);
  const [active,setActive]=ctx.useState("active",local);
  const [models,setModels]=ctx.useState("models",[]);
  const [filter,setFilter]=ctx.useState("filter","");
  const [status,setStatus]=ctx.useState("status","正在连接本机 Magpie…");
  const [busy,setBusy]=ctx.useState("busy",false);
  const [selected,setSelected]=ctx.useState("selected","");
  const [web,setWeb]=ctx.useState("web","");
  const [mobile,setMobile]=ctx.useState("mobile","");
  const [auto,setAutomatic]=ctx.useState("auto",false);
  const [detail,setDetail]=ctx.useState("detail","");
  const lock=ctx.useRef("lock",false);
  async function task(message,fn) {
    if (lock.current) return;
    lock.current=true;
    setBusy(true);
    setStatus(message);
    try { await fn(); }
    catch(e) { setStatus(String(e.message || e).slice(0,600)); }
    finally {lock.current=false;setBusy(false);}
  }
  async function refresh(device) {
    setActive(device);
    setDetail("");
    setModels([]);
    setFilter("");
    if (!device.online) {setStatus("设备离线，请在空间中重新连接。");return;}
    const ids=await inventory(device);
    setModels(ids);
    setStatus(ids.length ? "网关已连接 · "+ids.length+" 个模型和路由组" : "尚无模型。请打开控制台添加供应商。");
  }
  async function load() {
    await task("正在查找空间设备…",async()=>{
      let list=[local],warning="";
      try {setAutomatic(await autoEnabled());} catch (_) {warning=" · 自启设置读取失败";}
      try {
        const info=await Tools.System.terminal.info();
        if (String(info.platform).toLowerCase()==="android") setMobile(info.terminal || "unknown");
      } catch (_) { setMobile(""); }
      try { list=await devices(); } catch(e) {warning=" · 暂时无法读取空间设备";}
      const extras=(await profiles()).filter(p=>p.endpoint && !p.endpoint.startsWith(nodePrefix) && p.endpoint!==endpoint);
      list.push(...extras.map(p=>({id:p.id,url:p.endpoint,name:"自定义 · "+p.name,online:true,node:""})));
      setAll(list);
      const next=list.find(d=>d.url===active.url && d.id===active.id);
      if (!next) {setModels([]);setStatus("原设备已不可用，请重新选择。");return;}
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
    UI.Text({text:"Magpie",style:"headlineMedium"}),
    UI.Text({text:"选择网关设备",style:"titleMedium"}),
    UI.FlowRow({spacing:8},all.map(d=>UI.FilledTonalButton({
      key:d.id||d.url,enabled:!busy && d.online,
      text:(d.url===active.url?"✓  ":"")+d.name+(d.online?"":" · 离线"),
      onClick:()=>task("正在连接 "+d.name+"…",()=>refresh(d))
    }))),
    UI.Card({fillMaxWidth:true},[UI.Column({padding:16,spacing:10},[
      UI.Text({text:active.name,style:"titleLarge"}),
      UI.Text({text:status,style:"bodyMedium"}),
      ...(!active.node && !active.id?[
        UI.Row({fillMaxWidth:true,verticalAlignment:"center",spacing:10},[
          UI.Text({text:"随 Operit 启动网关",style:"titleMedium",weight:1}),
          UI.Switch({checked:auto,enabled:!busy,onCheckedChange:value=>task("保存自启设置…",async()=>{
            await setAuto(value);setAutomatic(value);
            setStatus(value?"已开启自启 · "+await ensureGateway():"已关闭自启");
          })})
        ]),
        UI.FlowRow({spacing:8},[
          UI.TextButton({text:"检查主程序版本",enabled:!busy,onClick:()=>task("正在检查版本…",async()=>setStatus(await versionAction()))}),
          UI.TextButton({text:"更新 Magpie 主程序",enabled:!busy,onClick:()=>task("正在执行 Magpie 官方更新…",async()=>setStatus(await versionAction(true)))})
        ])
      ]:[]),
      ...(mobile && !active.node && !active.id?[
        UI.Button({text:"安装或打开 Magpie",enabled:!busy,
          onClick:()=>task("正在检查终端…",async()=>{setWeb(await installAndroid(setStatus));setStatus("已安装。配置供应商后请刷新模型。");})})
      ]:[]),
      UI.FlowRow({spacing:8},[
        ...(!mobile && !active.node && !active.id?[UI.Button({text:"打开 Magpie 控制台",enabled:!busy,
          onClick:()=>task("正在打开管理页面…",async()=>{setWeb(await launch(active,true));setStatus("返回后可刷新模型列表。");})})]:[]),
        ...(!active.id && (!mobile || active.node)?[UI.FilledTonalButton({text:active.node?"启动远端网关":"启动网关",enabled:!busy && active.online,
          onClick:()=>task("正在启动 Magpie…",async()=>{await launch(active,false);await refresh(active);})})]:[]),
        UI.TextButton({text:"刷新设备和模型",enabled:!busy,onClick:load}),
        UI.FilledTonalButton({text:"同步全部模型及参数",enabled:!busy && active.online,
          onClick:()=>task("正在同步模型参数…",async()=>{
            const message=await syncModels(active);
            await refresh(active);
            setStatus(message);
          })}),
        ...(!active.id?["路由组详情","查看额度"].map((label,i)=>UI.TextButton({text:label,enabled:!busy && active.online,
          onClick:()=>task("正在读取"+label+"…",async()=>{
            setDetail(await inspectGateway(active,i?"quota":"groups"));setStatus(active.name+" · "+label);
          })})):[])
      ])
    ])]),
    ...(detail?[UI.Text({text:detail,style:"bodyMedium"}),UI.TextButton({text:"收起详情",onClick:()=>setDetail("")})]:[]),
    UI.Text({text:"聊天模型",style:"titleMedium"}),
    UI.TextField({value:filter,label:"搜索模型或路由组",singleLine:true,fillMaxWidth:true,onValueChange:setFilter})
  ];
  const visible=models.filter(id=>id.toLowerCase().includes(filter.trim().toLowerCase()));
  if (!visible.length && models.length) children.push(UI.Text({text:"没有匹配的模型。"}));
  for (const id of visible) {
    const chosen=selected===active.url+"#"+id;
    children.push(UI.Row({key:"model-"+id,fillMaxWidth:true,spacing:8,verticalAlignment:"center"},[
      UI.Text({text:id.startsWith("group/")?"路由组 · "+id.slice(6):id,style:"titleMedium",weight:1}),
      UI.TextButton({text:chosen?"已选用":"设为聊天模型",enabled:!busy,
        onClick:()=>task("正在配置供应商…",async()=>{
          setStatus(await choose(active,id));setSelected(active.url+"#"+id);
        })})
    ]));
  }
  return UI.LazyColumn({fillMaxSize:true,padding:18,spacing:12,onLoad:load},children);
}
