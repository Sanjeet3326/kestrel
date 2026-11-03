import { test } from 'vitest';
import assert from 'node:assert';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { DeepgramStream, listenUrl, parseMessage, transcribeDeepgram, vocabularyTerms } from '../src/main/deepgram';

test('builds live and pre-recorded URLs with model, language and vocabulary', () => {
  const live = new URL(listenUrl({ apiKey: 'k', model: 'nova-3' }, { live: true, language: 'auto', vocabulary: 'Kafka, PostgreSQL, rate limiter' }));
  assert.strictEqual(live.protocol, 'wss:');
  assert.strictEqual(live.hostname, 'api.deepgram.com');
  assert.strictEqual(live.searchParams.get('language'), 'multi');
  assert.strictEqual(live.searchParams.get('interim_results'), 'true');
  assert.deepStrictEqual(live.searchParams.getAll('keyterm'), ['Kafka', 'PostgreSQL', 'rate limiter']);
  assert.ok(!live.toString().includes('k&') && !live.searchParams.has('token'), 'key must not be in the URL');
  const batch = new URL(listenUrl({ apiKey: 'k', model: 'nova-2', baseUrl: 'http://127.0.0.1:9/' }, { live: false, language: 'hi', vocabulary: 'Go' }));
  assert.strictEqual(batch.protocol, 'http:');
  assert.strictEqual(batch.searchParams.get('language'), 'hi');
  assert.deepStrictEqual(batch.searchParams.getAll('keywords'), ['Go']);
  assert.strictEqual(batch.searchParams.get('interim_results'), null);
  assert.strictEqual(vocabularyTerms('a, b, x'.repeat(40)).length <= 20, true);
});

test('parses results, utterance end and errors', () => {
  assert.deepStrictEqual(parseMessage(JSON.stringify({ type: 'Results', is_final: true, speech_final: false, start: 1.5, duration: 0.5, channel: { alternatives: [{ transcript: 'hello there' }] } })),
    { result: { text: 'hello there', isFinal: true, speechFinal: false, start: 1.5, end: 2 } });
  assert.deepStrictEqual(parseMessage('{"type":"UtteranceEnd","last_word_end":2}'), { utteranceEnd: true });
  assert.deepStrictEqual(parseMessage('{"type":"Metadata"}'), null);
  assert.deepStrictEqual(parseMessage('not json'), null);
});

function fakeDeepgram(onConn: (ws: import('ws').WebSocket, protocols: string) => void) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, handleProtocols: (p) => (p.has('token') ? 'token' : false) });
  wss.on('connection', (ws, req) => onConn(ws, String(req.headers['sec-websocket-protocol'])));
  return new Promise<{ url: string; close(): void }>((resolve) => server.listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number };
    resolve({ url: `ws://127.0.0.1:${port}/v1/listen`, close: () => { wss.close(); server.close(); } });
  }));
}

test('live stream: authenticates via subprotocol, streams audio in order, delivers results, finalizes and closes', async () => {
  const got: { protocols?: string; bytes: number[]; control: string[] } = { bytes: [], control: [] };
  const srv = await fakeDeepgram((ws, protocols) => {
    got.protocols = protocols;
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        got.bytes.push(...(data as Buffer));
        if (got.bytes.length === 3) {
          ws.send(JSON.stringify({ type: 'Results', is_final: false, start: 0, duration: 1, channel: { alternatives: [{ transcript: 'tell me' }] } }));
          ws.send(JSON.stringify({ type: 'Results', is_final: true, speech_final: true, start: 0, duration: 2, channel: { alternatives: [{ transcript: 'Tell me about yourself.' }] } }));
        }
      } else {
        const m = JSON.parse(data.toString());
        got.control.push(m.type);
        if (m.type === 'Finalize') ws.send(JSON.stringify({ type: 'UtteranceEnd' }));
        if (m.type === 'CloseStream') ws.close(1000);
      }
    });
  });
  const results: string[] = [];
  let ended = 0;
  let closed: string | undefined | null = null;
  const s = new DeepgramStream(srv.url, 'secret-key', {
    onResult: (r) => results.push(`${r.isFinal ? 'F' : 'I'}:${r.text}`),
    onUtteranceEnd: () => { ended++; },
    onClose: (e) => { closed = e; },
  });
  s.send(Buffer.from([1])); // queued until the socket opens
  await s.ready();
  s.send(Buffer.from([2]));
  s.send(Buffer.from([3]));
  await new Promise((r) => setTimeout(r, 200));
  s.finalize();
  await new Promise((r) => setTimeout(r, 200));
  s.close();
  await new Promise((r) => setTimeout(r, 300));
  srv.close();
  assert.deepStrictEqual(got.protocols?.split(',').map((x) => x.trim()), ['token', 'secret-key']);
  assert.deepStrictEqual(got.bytes, [1, 2, 3]);
  assert.deepStrictEqual(results, ['I:tell me', 'F:Tell me about yourself.']);
  assert.strictEqual(ended, 1);
  assert.deepStrictEqual(got.control, ['Finalize', 'CloseStream']);
  assert.strictEqual(closed, undefined, 'a normal close reports no error');
});

test('live stream reports a rejected key', async () => {
  const server = http.createServer((_q, res) => { res.statusCode = 401; res.end(); });
  server.on('upgrade', (_req, socket) => { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  let closed: string | undefined;
  const s = new DeepgramStream(`ws://127.0.0.1:${port}/v1/listen`, 'bad', { onResult() {}, onUtteranceEnd() {}, onClose: (e) => { closed = e; } });
  await assert.rejects(s.ready(), /rejected the API key/);
  await new Promise((r) => setTimeout(r, 100));
  server.close();
  assert.match(String(closed), /rejected the API key/);
});

test('pre-recorded transcription sends the clip with token auth', async () => {
  let auth = '';
  let type = '';
  let size = 0;
  const server = http.createServer((req, res) => {
    auth = String(req.headers.authorization);
    type = String(req.headers['content-type']);
    req.on('data', (c: Buffer) => { size += c.length; });
    req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ results: { channels: [{ alternatives: [{ transcript: ' Hello world. ' }] }] } })); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  const text = await transcribeDeepgram({ audio: Buffer.alloc(500), mimeType: 'audio/webm', conn: { apiKey: 'dg-key', model: 'nova-3', baseUrl: `http://127.0.0.1:${port}` } });
  server.close();
  assert.strictEqual(text, 'Hello world.');
  assert.strictEqual(auth, 'Token dg-key');
  assert.strictEqual(type, 'audio/webm');
  assert.strictEqual(size, 500);
});
