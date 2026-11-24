import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { HOST, PORT, CLIENT_DIST } from './config.js';
import { api } from './routes/index.js';
import { db } from './db.js';
import { syncAll } from './services/sync.js';
import { sourceInfo } from './source/conn.js';

const app = express();
app.use(express.json());
app.use('/api', api);

if (fs.existsSync(CLIENT_DIST)) {
  app.use(express.static(CLIENT_DIST));
  app.get('*', (req, res) => res.sendFile(path.join(CLIENT_DIST, 'index.html')));
} else {
  app.get('/', (req, res) => res.type('text/plain').send('前端未构建：在 client 目录执行 npm run build'));
}

app.use((err, req, res, next) => {
  console.error('[api]', err.message);
  res.status(500).json({ error: err.message });
});

app.listen(PORT, HOST, () => {
  console.log(`APS 服务已启动  http://127.0.0.1:${PORT}`);
  console.log(`源库  ${sourceInfo().parts}`);
  console.log(`      ${sourceInfo().craft}`);
  (async () => {
    try {
      const r = await syncAll();
      console.log(`[sync] 机台 ${r.machines.ok}/${r.machines.total}（${r.machines.source}）· 工艺零件 ${r.craft.parts}（工序 ${r.craft.opTotal}）· 订单池 ${r.pool.ok}/${r.pool.total} 可排`);
    } catch (e) {
      console.warn(`[sync] 首次同步失败：${e.message}（可在页面点「同步」重试）`);
    }
  })();
});

process.on('SIGINT', () => { db.close(); process.exit(0); });
