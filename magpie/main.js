"use strict";
const endpoint = "http://127.0.0.1:3425/v1";
const typeId = "toolpkg:io.github.xinchenok.magpie:magpie";
const route = "toolpkg:io.github.xinchenok.magpie:ui:control";
const nodePrefix = "http://127.0.0.1:3425/operit-device/";

function target(apiEndpoint) {
  if (!(apiEndpoint || "").startsWith(nodePrefix)) return "";
  const id = apiEndpoint.slice(nodePrefix.length).replace(/\/v1\/?$/, "");
  if (!/^[a-zA-Z0-9_.:-]+$/.test(id)) throw new Error("设备标识无效，请重新选择空间设备。");
  return id;
}

function base(config) {
  let url = (config.apiEndpoint || endpoint).trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/?#@\s]+(?:\/[^?#\s]*)?$/i.test(url))
    throw new Error("请填写 Magpie 的 HTTP 或 HTTPS 服务地址，不含查询参数。");
  url = url.replace(/\/(chat\/completions|models)$/i, "");
  return /\/v1$/i.test(url) ? url : url + "/v1";
}

async function request(config, path, data) {
  const node = target(config.apiEndpoint);
  const url = (node ? endpoint : base(config)) + path;
  const headers = {Accept:"application/json", Authorization:"Bearer " + ((config.apiKey || "").trim() || "magpie")};
  const options = {url, headers, method:data ? "POST" : "GET", follow_redirects:false, responseType:"text"};
  if (data) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  let response;
  try {
    const host = node ? Tools.device(node, {timeoutMs:data ? 180000 : 15000}) : Tools;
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

async function listModels({eventPayload:{config}}) {
  const {data} = await request(config, "/models");
  if (!Array.isArray(data)) throw new Error("模型列表缺少 data 数组。");
  const seen = new Set(), models = [];
  for (const row of data) {
    const id = row && typeof row.id === "string" && row.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({id, name:id.startsWith("group/") ? "路由组 · " + id.slice(6) : id,
      capabilities:{imageInput:false, toolCall:false}});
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
  for (const param of p.modelParameters || []) {
    if (param && param.enabled !== false && ["temperature","top_p","max_tokens","frequency_penalty","presence_penalty"].includes(param.name)
        && Number.isFinite(param.value)) body[param.name] = param.value;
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
exports.registerToolPkg = function registerToolPkg() {
  ToolPkg.registerAiProvider({
    id:"magpie", displayName:"Magpie", category:"relay", defaultEndpoint:endpoint,
    description:"连接自建 Magpie 网关。默认密钥为 magpie，也可使用网关签发的密钥。",
    authMethods:[{id:"key", kind:"api_key", label:"Magpie 网关密钥"}],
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
    usage:"/magpie [devices | list | use <model>] [device-id]", function:command});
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
  return [local, ...graph.devices.filter(d=>d.deviceId && d.deviceId !== graph.currentDeviceId)
    .map(d=>({node:d.deviceId,name:d.deviceName || d.deviceId,
      online:d.online !== false,url:nodePrefix+d.deviceId+"/v1"}))];
}

async function profiles() {
  const r = await core("model","provider-list");
  if (Array.isArray(r.providers)) return r.providers.filter(p=>p.providerTypeId===typeId);
  if (typeof r!=="string" || !/Providers:| \| /.test(r)) throw new Error("无法读取 Operit 供应商列表。");
  return r.split(/\r?\n/).filter(line=>line.includes(" | "+typeId+" | ")).map(line=>{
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

async function choose(device,model) {
  let p=await findProfile(device);
  if (!p) {
    const result=await core("model","provider-create","Magpie · "+device.name,typeId,device.url,"--auth-method","key");
    const id=result.providerId || (String(result).match(/Created provider (\S+)/)||[])[1];
    if (!id) throw new Error("创建供应商失败，请检查 Operit 模型设置。");
    p={id,models:[],apiKeyLength:0};
  }
  if (!device.id && p.apiKeyLength===undefined) {
    const info=await core("model","provider-show",p.id);
    p.apiKeyLength=typeof info==="string" ? Number((info.match(/API key length: (\d+)/)||[])[1]) : info.apiKeyLength;
    if (typeof info==="string") p.models=info.split(/\r?\n/).filter(s=>s.startsWith("- ")).map(s=>({id:s.slice(2)}));
  }
  if (!device.id && p.apiKeyLength===0) await core("model","provider-set-key",p.id,"magpie");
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
  if (op==="devices") {
    const list=await devices();
    return {stdout:list.map(d=>d.name+" · "+(d.node||"local")+" · "+(d.online?"在线":"离线")).join("\n")+"\n",json:list};
  }
  const id=op==="use"?node:arg;
  const device=!id || id==="local"?local:(await devices()).find(d=>d.node===id);
  if (!device || !device.online) throw new Error("设备离线或不在当前空间。");
  if (op!=="list" && op!=="use") throw new Error("用法：/magpie devices、/magpie list 或 /magpie use 模型ID [设备ID]");
  const ids=await inventory(device);
  if (op==="list") return {stdout:device.name+" · "+ids.length+" 个模型和路由组\n"+ids.join("\n")+"\n",json:ids};
  if (!ids.includes(arg)) throw new Error("该设备没有此模型，请先使用 /magpie list 查询。");
  return {stdout:(await choose(device,arg))+"\n",json:{model:arg,device:device.node||"local"}};
}

// 管理链接只在当前会话中使用，不写入供应商配置。
function consoleLink(text) {
  const normalized=String(text).replace(/\x1b\[[0-9;]*m/g,"").replace(/\r?\n(?=[a-zA-Z0-9_.~-]+(?:\r?\n|$))/g,"");
  const hit=normalized.match(/http:\/\/127\.0\.0\.1:\d{1,5}\/[?#]k=[a-zA-Z0-9_.~-]{16,}/);
  return hit ? hit[0] : "";
}

const mobilePath='PATH="$HOME/.local/share/operit-magpie/bin:$PATH" ';
const androidHint="请在 Operit 终端设置中启用 Linux（PRoot）或连接 Termux，设为默认终端后重试。";
function mobileInstaller(kind) {
  if (!["termux","proot","chroot"].includes(kind)) throw new Error(androidHint);
  const android=kind==="termux";
  const asset=android?"android-arm64":"linux-arm64";
  const sha=android?"ff7f024274871aa233b5a889a1acbf10d9f071d3fb17cc8ac1f279092444ba03":
    "c2acb934e85f2dcc31d42e385330699420f742800f21d5ba194f1109e60135dc";
  const url="https://github.com/yetone/magpie-releases/releases/download/v0.1.6826/magpie-cli-"+asset;
  // 使用独立目录，保留用户在其他位置安装的版本。
  return [
    '( umask 077',
    'case "$(uname -m)" in aarch64|arm64) ;; *) exit 41 ;; esac',
    'test -n "$HOME" || exit 42',
    'd="$HOME/.local/share/operit-magpie/bin"',
    'mkdir -p "$d" || exit 42',
    'command -v sha256sum >/dev/null || exit 43',
    'hash='+sha,
    'valid() { test -f "$1" && echo "$hash  $1" | sha256sum -c - >/dev/null 2>&1; }',
    'if valid "$d/magpie"; then chmod 700 "$d/magpie" || exit 42; exit 0; fi',
    'f=$(mktemp "$d/.download.XXXXXX") || exit 42',
    "trap 'rm -f -- \"$f\"' EXIT",
    'url='+url,
    'if command -v curl >/dev/null; then curl -fLsS --connect-timeout 15 --retry 2 --max-time 180 -o "$f" "$url" || exit 45',
    'elif command -v wget >/dev/null; then wget -T 60 -t 2 -O "$f" "$url" || exit 45',
    'else exit 44; fi',
    'valid "$f" || exit 46',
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

async function installAndroid(notify) {
  const t=Tools.System.terminal;
  const info=await t.info();
  if (String(info.platform).toLowerCase()!=="android") throw new Error("请在安卓手机本机运行安装。");
  const sessionName="Operit Magpie Web";
  const old=await runningSession(Tools,sessionName,info);
  const command=mobileInstaller(info.terminal)+' && echo MAGPIE_READY && exec "$HOME/.local/share/operit-magpie/bin/magpie" web --addr 127.0.0.1:0 --no-open';
  notify("正在检查本机组件…");
  let r=old?{sessionId:old.sessionId,timedOut:true}:await t.run({sessionName,command,waitMs:1800,
    ...(info.defaultProfileId?{profileId:info.defaultProfileId}:{})});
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
  const host=device.node?Tools.device(device.node):Tools;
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
  const host=device.node?Tools.device(device.node):Tools;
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
      try {
        const info=await Tools.System.terminal.info();
        if (String(info.platform).toLowerCase()==="android") setMobile(info.terminal || "unknown");
      } catch (_) { setMobile(""); }
      try { list=await devices(); } catch(e) {warning=" · 暂时无法读取空间设备";}
      const extras=(await profiles()).filter(p=>p.endpoint && !target(p.endpoint) && p.endpoint!==endpoint);
      list.push(...extras.map(p=>({id:p.id,url:p.endpoint,name:p.name,online:true,node:""})));
      setAll(list);
      const next=list.find(d=>d.url===active.url)||local;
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
      ...(mobile && !active.node && !active.id?[
        UI.Text({text:["termux","proot","chroot"].includes(mobile)?
          "安卓 ARM64 · "+mobile+" · 首次安装从 GitHub 下载约 100 MB，校验后启动本机服务。":androidHint,style:"bodySmall"}),
        UI.Button({text:"安装或打开 Magpie",enabled:!busy,
          onClick:()=>task("正在检查终端…",async()=>{setWeb(await installAndroid(setStatus));setStatus("已安装。配置供应商后请刷新模型。");})})
      ]:[]),
      UI.FlowRow({spacing:8},[
        ...(!mobile && !active.node && !active.id?[UI.Button({text:"打开 Magpie 控制台",enabled:!busy,
          onClick:()=>task("正在打开管理页面…",async()=>{setWeb(await launch(active,true));setStatus("返回后可刷新模型列表。");})})]:[]),
        ...(!active.id && (!mobile || active.node)?[UI.FilledTonalButton({text:active.node?"启动远端网关":"启动网关",enabled:!busy && active.online,
          onClick:()=>task("正在启动 Magpie…",async()=>{await launch(active,false);await refresh(active);})})]:[]),
        UI.TextButton({text:"刷新设备和模型",enabled:!busy,onClick:load}),
        ...(!active.id?["路由组详情","查看额度"].map((label,i)=>UI.TextButton({text:label,enabled:!busy && active.online,
          onClick:()=>task("正在读取"+label+"…",async()=>{
            setDetail(await inspectGateway(active,i?"quota":"groups"));setStatus(active.name+" · "+label);
          })})):[])
      ]),
      UI.Text({text:active.node?"请求通过 Operit 空间发送给所选设备。管理页面需在该设备打开。":
        active.id?"沿用 Operit 中已配置的网关和密钥。":"默认连接本机。启动操作会在 Operit 终端运行服务。",style:"bodySmall"})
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
      UI.Column({weight:1,spacing:2},[
        UI.Text({text:id,style:"titleSmall"}),
        UI.Text({text:id.startsWith("group/")?"路由组":"模型",style:"bodySmall"})
      ]),
      UI.TextButton({text:chosen?"已选用":"设为聊天模型",enabled:!busy,
        onClick:()=>task("正在配置供应商…",async()=>{
          setStatus(await choose(active,id));setSelected(active.url+"#"+id);
        })})
    ]));
  }
  return UI.LazyColumn({fillMaxSize:true,padding:18,spacing:12,onLoad:load},children);
}
