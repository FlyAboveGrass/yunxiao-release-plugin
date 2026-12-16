#!/usr/bin/env node

import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createForwarder } from './yunxiao-mcp-proxy.mjs';

const protocolVersion = '2025-06-18';
const repositoryRoot = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), '..');
const defaultVersion = JSON.parse(readFileSync(resolve(repositoryRoot, 'package.json'), 'utf8')).version;

const fail = (message) => {
  throw new Error(message);
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const findResponseMessage = (messages, id, label) => {
  const match = messages.find((message) => message && message.id === id)
    ?? messages.find((message) => message && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error')));
  if (!match) fail(`云效 MCP ${label} 未返回有效响应`);
  return match;
};

const formatRpcError = (label, error) => {
  const code = error?.code !== undefined ? ` (${error.code})` : '';
  const message = error?.message || '未知 JSON-RPC 错误';
  return `云效 MCP ${label} 失败${code}：${message}`;
};

const extractErrorText = (result) => {
  const textParts = Array.isArray(result?.content)
    ? result.content.filter((item) => item?.type === 'text' && typeof item.text === 'string').map((item) => item.text.trim()).filter(Boolean)
    : [];
  return textParts.join('\n') || JSON.stringify(result);
};

// 解析 MCP tools/call 返回内容：优先展开单条 JSON 文本或 structuredContent，保证 stdout 始终为干净 JSON。
export const extractToolOutput = (result, { raw = false } = {}) => {
  if (raw) return result;
  if (result && Object.hasOwn(result, 'structuredContent') && result.structuredContent !== undefined) {
    return result.structuredContent;
  }
  if (Array.isArray(result?.content) && result.content.length === 1 && result.content[0]?.type === 'text') {
    const text = result.content[0].text;
    try {
      return JSON.parse(text);
    } catch {
      return { text };
    }
  }
  return result ?? {};
};

// 创建一次性云效 MCP 客户端，自动完成 initialize -> notifications/initialized 握手。
export const createMcpClient = async ({
  env = process.env,
  fetchImpl = fetch,
  clientVersion = defaultVersion,
  timeoutMs,
} = {}) => {
  const forward = createForwarder({ env, fetchImpl, timeoutMs });
  const initReplies = await forward({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: 'yunxiao-release', version: clientVersion },
    },
  });
  const initMessage = findResponseMessage(initReplies, 1, 'initialize');
  if (initMessage.error) fail(formatRpcError('initialize', initMessage.error));

  await forward({ jsonrpc: '2.0', method: 'notifications/initialized' });

  let nextId = 2;
  const request = async (method, params = {}) => {
    const id = nextId++;
    const replies = await forward({ jsonrpc: '2.0', id, method, params });
    const message = findResponseMessage(replies, id, method);
    if (message.error) fail(formatRpcError(method, message.error));
    return message.result;
  };

  return {
    initializeResult: initMessage.result,
    listTools: async () => {
      const tools = [];
      let cursor;
      do {
        const result = await request('tools/list', cursor ? { cursor } : {});
        if (Array.isArray(result?.tools)) tools.push(...result.tools);
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    callTool: async (name, args = {}, { raw = false } = {}) => {
      const result = await request('tools/call', { name, arguments: args });
      if (result?.isError) fail(`云效 MCP 工具 ${name} 调用失败：${extractErrorText(result)}`);
      return extractToolOutput(result, { raw });
    },
  };
};

const readStdinText = async (stdin = process.stdin) => {
  const chunks = [];
  for await (const chunk of stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

const parseToolArgumentsJson = (rawText, label) => {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    fail(`${label} 不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isPlainObject(parsed)) fail(`${label} 必须是 JSON 对象`);
  return parsed;
};

export const printMcpHelp = (write = console.log) => {
  write(`Usage:
  yunxiao-release mcp tools [--name <tool>] [--names-only] [--raw]
  yunxiao-release mcp call <tool> [--json '<json>' | --json-file <path|->] [--raw]

Options:
  --name <tool>        仅输出指定工具的完整 Schema
  --names-only         仅输出全部工具名称数组
  --json '<json>'      传给 tools/call 的 JSON 对象参数（默认 {}）
  --json-file <path>   从 JSON 文件读取参数；传 - 表示从 stdin 读取
  --raw                原样输出 MCP tools/call 或 tools/list 结果`);
};

// 解析 mcp 子命令参数，严格校验选项互斥和缺失值。
const parseToolsArgs = (args) => {
  let name = null;
  let namesOnly = false;
  let raw = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--names-only') namesOnly = true;
    else if (token === '--raw') raw = true;
    else if (token === '--name') {
      if (index + 1 >= args.length || !args[index + 1]) fail('--name 缺少工具名称');
      name = args[++index];
    } else {
      fail(`未知选项: ${token}`);
    }
  }
  if (name && namesOnly) fail('--name 和 --names-only 不能同时使用');
  return { name, namesOnly, raw };
};

// 解析 mcp call 子命令参数，确保 --json 与 --json-file 互斥。
const parseCallArgs = (args) => {
  let toolName = null;
  let jsonText = null;
  let jsonFile = null;
  let raw = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--raw') {
      raw = true;
    } else if (token === '--json') {
      if (index + 1 >= args.length) fail('--json 缺少参数值');
      jsonText = args[++index];
    } else if (token === '--json-file') {
      if (index + 1 >= args.length || !args[index + 1]) fail('--json-file 缺少文件路径');
      jsonFile = args[++index];
    } else if (token.startsWith('-')) {
      fail(`未知选项: ${token}`);
    } else if (!toolName) {
      toolName = token;
    } else {
      fail(`多余的参数: ${token}`);
    }
  }
  if (!toolName) fail('mcp call 必须指定工具名称');
  if (jsonText !== null && jsonFile !== null) fail('--json 和 --json-file 不能同时使用');
  return { toolName, jsonText, jsonFile, raw };
};

// 执行 mcp CLI 入口：返回要输出到 stdout 的对象（或 null 表示已输出帮助）。
export const runMcpCli = async (argv, {
  env = process.env,
  fetchImpl = fetch,
  stdin = process.stdin,
  writeHelp = console.log,
  timeoutMs,
} = {}) => {
  const [subcommand, ...rest] = argv;
  if (!subcommand || subcommand === '--help' || subcommand === '-h' || subcommand === 'help') {
    printMcpHelp(writeHelp);
    return null;
  }
  if (rest.includes('--help') || rest.includes('-h')) {
    printMcpHelp(writeHelp);
    return null;
  }
  if (subcommand === 'tools') {
    const options = parseToolsArgs(rest);
    const client = await createMcpClient({ env, fetchImpl, timeoutMs });
    const tools = await client.listTools();
    if (options.raw) return { tools };
    if (options.namesOnly) return tools.map((tool) => tool.name);
    if (options.name) {
      const matched = tools.find((tool) => tool.name === options.name);
      if (!matched) fail(`未找到 MCP 工具: ${options.name}`);
      return matched;
    }
    return tools;
  }
  if (subcommand === 'call') {
    const options = parseCallArgs(rest);
    let rawJson = '{}';
    let label = '--json';
    if (options.jsonText !== null) {
      rawJson = options.jsonText;
    } else if (options.jsonFile !== null) {
      label = options.jsonFile === '-' ? 'stdin' : options.jsonFile;
      rawJson = options.jsonFile === '-'
        ? await readStdinText(stdin)
        : readFileSync(resolve(options.jsonFile), 'utf8');
    }
    const parsedArgs = parseToolArgumentsJson(rawJson, label);
    const client = await createMcpClient({ env, fetchImpl, timeoutMs });
    return client.callTool(options.toolName, parsedArgs, { raw: options.raw });
  }
  fail(`未知 mcp 子命令: ${subcommand}`);
};

const main = async () => {
  const output = await runMcpCli(process.argv.slice(2));
  if (output !== null) console.log(JSON.stringify(output, null, 2));
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
