"use strict";
const endpoint = "http://127.0.0.1:3425/v1";

function base(config) {
  let url = (config.apiEndpoint || endpoint).trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/?#@\s]+(?:\/[^?#\s]*)?$/i.test(url))
    throw new Error("请填写 Magpie 的 HTTP 或 HTTPS 服务地址，不含查询参数。");
  url = url.replace(/\/(chat\/completions|models)$/i, "");
  return /\/v1$/i.test(url) ? url : url + "/v1";
}

async function request(config, path, data) {
  const url = base(config) + path;
  const headers = {Accept:"application/json", Authorization:"Bearer " + ((config.apiKey || "").trim() || "magpie")};
  const options = {url, headers, method:data ? "POST" : "GET", follow_redirects:false, responseType:"text"};
  if (data) {
    headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(data);
  }
  let response;
  try {
    response = await Tools.Net.http(options);
  } catch (_) {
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
exports.registerToolPkg = function registerToolPkg() {
  ToolPkg.registerAiProvider({
    id:"magpie", displayName:"Magpie", category:"relay", defaultEndpoint:endpoint,
    description:"连接自建 Magpie 网关。默认密钥为 magpie，也可使用网关签发的密钥。",
    authMethods:[{id:"key", kind:"api_key", label:"Magpie 网关密钥"}],
    listModels:{function:listModels}, testConnection:{function:testConnection},
    sendMessage:{function:sendMessage}, calculateInputTokens:{function:calculateInputTokens}
  });
  return true;
};
