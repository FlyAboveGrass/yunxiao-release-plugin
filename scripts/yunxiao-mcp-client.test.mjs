#!/usr/bin/env node

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { Readable } from 'node:stream';

import { createMcpClient, extractToolOutput, runMcpCli } from './yunxiao-mcp-client.mjs';
import { resolveCredentialPath } from './yunxiao-mcp-proxy.mjs';

const createMockServer = (handlers) => {
  const requests = [];
  const fetchImpl = async (_url, request) => {
    const payload = JSON.parse(request.body);
    requests.push({ headers: request.headers, payload });
    const handler = handlers[payload.method];
    if (!handler) throw new Error(`unexpected method: ${payload.method}`);
    return handler(payload, request.headers, requests);
  };
  return { requests, fetchImpl };
};

const jsonResponse = (body, extraHeaders = {}, status = 200) => new Response(
  body === null ? '' : JSON.stringify(body),
  { status, headers: { 'content-type': 'application/json', ...extraHeaders } },
);

// 覆盖一次性 MCP 握手、分页工具列表、参数解析、输出展开与各类错误分支。
const run = async () => {
  const root = mkdtempSync(resolve(tmpdir(), 'yunxiao-mcp-client-'));
  const env = { HOME: root };
  const credPath = resolveCredentialPath(env);
  mkdirSync(dirname(credPath), { recursive: true });
  writeFileSync(credPath, 'YUNXIAO_ACCESS_TOKEN=secret-token-value\n', { mode: 0o600 });

  try {
    // 1. 分页 tools/list、SSE tools/call 与会话头传递
    let listPage = 0;
    const okServer = createMockServer({
      initialize: (payload) => jsonResponse(
        { jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'yunxiao' } } },
        { 'mcp-session-id': 'sess-42' },
      ),
      'notifications/initialized': () => new Response('', { status: 202 }),
      'tools/list': (payload) => {
        listPage += 1;
        if (listPage === 1) {
          return jsonResponse({
            jsonrpc: '2.0',
            id: payload.id,
            result: {
              tools: [{ name: 'get_current_user', description: 'current user', inputSchema: { type: 'object' } }],
              nextCursor: 'page-2',
            },
          });
        }
        return jsonResponse({
          jsonrpc: '2.0',
          id: payload.id,
          result: {
            tools: [{ name: 'get_repository', description: 'repo', inputSchema: { type: 'object', required: ['repositoryId'] } }],
          },
        });
      },
      'tools/call': (payload) => {
        if (payload.params.name === 'plain_text_tool') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: payload.id,
            result: { content: [{ type: 'text', text: 'plain output' }] },
          });
        }
        if (payload.params.name === 'structured_tool') {
          return jsonResponse({
            jsonrpc: '2.0',
            id: payload.id,
            result: { structuredContent: { ok: true, args: payload.params.arguments } },
          });
        }
        const sse = `event: message\ndata: ${JSON.stringify({
          jsonrpc: '2.0',
          id: payload.id,
          result: { content: [{ type: 'text', text: JSON.stringify({ userId: 'u-1', echo: payload.params.arguments }) }] },
        })}\n\n`;
        return new Response(sse, { headers: { 'content-type': 'text/event-stream' } });
      },
    });

    const tools = await runMcpCli(['tools'], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(tools.map((t) => t.name), ['get_current_user', 'get_repository']);
    assert.equal(okServer.requests[0].payload.method, 'initialize');
    assert.equal(okServer.requests[1].payload.method, 'notifications/initialized');
    assert.equal(okServer.requests[1].headers['Mcp-Session-Id'], 'sess-42');
    assert.equal(okServer.requests[1].headers['MCP-Protocol-Version'], '2025-06-18');
    assert.equal(okServer.requests[2].payload.method, 'tools/list');
    assert.equal(okServer.requests[3].payload.params.cursor, 'page-2');

    listPage = 0;
    const names = await runMcpCli(['tools', '--names-only'], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(names, ['get_current_user', 'get_repository']);

    listPage = 0;
    const singleTool = await runMcpCli(['tools', '--name', 'get_repository'], { env, fetchImpl: okServer.fetchImpl });
    assert.equal(singleTool.name, 'get_repository');

    listPage = 0;
    await assert.rejects(
      () => runMcpCli(['tools', '--name', 'missing_tool'], { env, fetchImpl: okServer.fetchImpl }),
      /未找到 MCP 工具: missing_tool/,
    );

    const calledDefault = await runMcpCli(['call', 'get_current_user'], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(calledDefault, { userId: 'u-1', echo: {} });

    const calledJson = await runMcpCli(['call', 'get_current_user', '--json', '{"organizationId":"org-1"}'], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(calledJson, { userId: 'u-1', echo: { organizationId: 'org-1' } });

    const argFile = resolve(root, 'args.json');
    writeFileSync(argFile, '{"organizationId":"org-file"}');
    const calledFile = await runMcpCli(['call', 'structured_tool', '--json-file', argFile], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(calledFile, { ok: true, args: { organizationId: 'org-file' } });

    const calledStdin = await runMcpCli(['call', 'structured_tool', '--json-file', '-'], {
      env,
      fetchImpl: okServer.fetchImpl,
      stdin: Readable.from(['{"from":"stdin"}']),
    });
    assert.deepEqual(calledStdin, { ok: true, args: { from: 'stdin' } });

    const calledPlain = await runMcpCli(['call', 'plain_text_tool'], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(calledPlain, { text: 'plain output' });

    const calledRaw = await runMcpCli(['call', 'plain_text_tool', '--raw'], { env, fetchImpl: okServer.fetchImpl });
    assert.deepEqual(calledRaw, { content: [{ type: 'text', text: 'plain output' }] });

    // 2. 参数校验错误与帮助输出
    let helpText = '';
    const helpResult = await runMcpCli(['--help'], { writeHelp: (text) => { helpText = text; } });
    assert.equal(helpResult, null);
    assert.match(helpText, /yunxiao-release mcp call/);

    await assert.rejects(() => runMcpCli(['unknown']), /未知 mcp 子命令/);
    await assert.rejects(() => runMcpCli(['tools', '--name', 'a', '--names-only']), /不能同时使用/);
    await assert.rejects(() => runMcpCli(['call']), /必须指定工具名称/);
    await assert.rejects(() => runMcpCli(['call', 'foo', '--json', '{}', '--json-file', argFile]), /不能同时使用/);
    await assert.rejects(() => runMcpCli(['call', 'foo', '--json', '[]']), /必须是 JSON 对象/);
    await assert.rejects(() => runMcpCli(['call', 'foo', '--json', '{bad']), /不是合法 JSON/);

    // 3. 错误分支：HTTP 失败、JSON-RPC 错误、工具 isError、缺失 Token（均不得泄露 Token）
    const httpFail = createMockServer({
      initialize: () => new Response('Unauthorized', { status: 401 }),
    });
    await assert.rejects(
      () => runMcpCli(['tools'], { env, fetchImpl: httpFail.fetchImpl }),
      (error) => {
        assert.match(error.message, /HTTP 401/);
        assert.doesNotMatch(error.message, /secret-token-value/);
        return true;
      },
    );

    const rpcFail = createMockServer({
      initialize: (payload) => jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2025-06-18' } }),
      'notifications/initialized': () => new Response('', { status: 202 }),
      'tools/call': (payload) => jsonResponse({ jsonrpc: '2.0', id: payload.id, error: { code: -32602, message: 'invalid params' } }),
    });
    await assert.rejects(
      () => runMcpCli(['call', 'get_current_user'], { env, fetchImpl: rpcFail.fetchImpl }),
      /tools\/call 失败 \(-32602\)：invalid params/,
    );

    const toolIsError = createMockServer({
      initialize: (payload) => jsonResponse({ jsonrpc: '2.0', id: payload.id, result: { protocolVersion: '2025-06-18' } }),
      'notifications/initialized': () => new Response('', { status: 202 }),
      'tools/call': (payload) => jsonResponse({
        jsonrpc: '2.0',
        id: payload.id,
        result: { isError: true, content: [{ type: 'text', text: 'repository not found' }] },
      }),
    });
    await assert.rejects(
      () => runMcpCli(['call', 'get_repository'], { env, fetchImpl: toolIsError.fetchImpl }),
      /工具 get_repository 调用失败：repository not found/,
    );

    const missingTokenEnv = { HOME: resolve(root, 'empty-home') };
    await assert.rejects(() => createMcpClient({ env: missingTokenEnv, fetchImpl: okServer.fetchImpl }), /云效全局 Token 未配置/);

    // 4. 请求超时控制（选项与环境变量）以及非法超时参数校验
    let seenSignal = null;
    const hangingFetch = async (_url, request) => {
      seenSignal = request.signal;
      return new Promise((_resolve, reject) => {
        const keepAlive = setTimeout(() => {}, 5_000);
        request.signal.addEventListener('abort', () => {
          clearTimeout(keepAlive);
          reject(request.signal.reason);
        }, { once: true });
      });
    };
    await assert.rejects(
      () => runMcpCli(['tools'], { env, fetchImpl: hangingFetch, timeoutMs: 25 }),
      (error) => {
        assert.match(error.message, /云效 MCP 请求超时（25ms）/);
        assert.doesNotMatch(error.message, /secret-token-value/);
        return true;
      },
    );
    assert.equal(seenSignal instanceof AbortSignal, true);

    await assert.rejects(
      () => runMcpCli(['call', 'get_current_user'], { env: { ...env, YUNXIAO_MCP_TIMEOUT_MS: '20' }, fetchImpl: hangingFetch }),
      /云效 MCP 请求超时（20ms）/,
    );

    await assert.rejects(
      () => createMcpClient({ env: { ...env, YUNXIAO_MCP_TIMEOUT_MS: '0' }, fetchImpl: okServer.fetchImpl }),
      /无效的 MCP 请求超时时间/,
    );

    assert.deepEqual(extractToolOutput({ content: [{ type: 'text', text: '{"a":1}' }] }), { a: 1 });
    console.log('yunxiao-mcp-client self-test passed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

await run();
