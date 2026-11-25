import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');            // server/
export const PROJECT = path.resolve(ROOT, '..');              // APS/
export const DATA_DIR = path.join(ROOT, 'data');

// 本系统库
export const APS_DB = process.env.APS_DB || path.join(DATA_DIR, 'aps.db');

// 源库（只读兜底）；换机器时用环境变量覆盖，不写死在代码里
export const SRC_PARTS_DB =
  process.env.SRC_PARTS_DB || 'F:/汽车零件管理系统/server/data/parts.db';
export const SRC_CRAFT_DB =
  process.env.SRC_CRAFT_DB || 'F:/CNC/工艺工程小组/工艺电子册/data/craft.db';

// 零件管理系统开放接口（优先于直连数据库）。密钥只放 server/config.local.json，不入库
const localCfgFile = path.join(ROOT, 'config.local.json');
let localCfg = {};
if (fs.existsSync(localCfgFile)) {
  try { localCfg = JSON.parse(fs.readFileSync(localCfgFile, 'utf8')); } catch { localCfg = {}; }
}
export const SRC_API_BASE = process.env.SRC_API_BASE || localCfg.srcApiBase || '';
export const SRC_API_KEY = process.env.SRC_API_KEY || localCfg.srcApiKey || '';
export const apiReady = () => Boolean(SRC_API_BASE && SRC_API_KEY);

// 工艺电子册开放接口（待对方上线后启用；未配置时读本地库）
export const CRAFT_API_BASE = process.env.CRAFT_API_BASE || localCfg.craftApiBase || '';
export const CRAFT_API_KEY = process.env.CRAFT_API_KEY || localCfg.craftApiKey || '';
export const craftApiReady = () => Boolean(CRAFT_API_BASE && CRAFT_API_KEY);

export const PORT = Number(process.env.PORT || 8200);
export const HOST = process.env.HOST || '0.0.0.0';
export const CLIENT_DIST = path.join(PROJECT, 'client', 'dist');

export const DEFAULT_SETTINGS = {
  buffer_days: '7',        // 交期缓冲：7 个自然日
  deburr_occupy_ratio: '0.5', // 去毛刺+缓冲占用机台的比例（一半）
  duration_mode: 'linear',
  shift_minutes: '480',    // 每日可用工作分钟（08:00-12:00 + 13:00-17:00）
  efficiency: '1',
};
