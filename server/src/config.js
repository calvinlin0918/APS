import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');            // server/
export const PROJECT = path.resolve(ROOT, '..');              // APS/
export const DATA_DIR = path.join(ROOT, 'data');

// 本系统库
export const APS_DB = process.env.APS_DB || path.join(DATA_DIR, 'aps.db');

// 源库（只读）；换机器时用环境变量覆盖，不写死在代码里
export const SRC_PARTS_DB =
  process.env.SRC_PARTS_DB || 'F:/汽车零件管理系统/server/data/parts.db';
export const SRC_CRAFT_DB =
  process.env.SRC_CRAFT_DB || 'F:/CNC/工艺工程小组/工艺电子册/data/craft.db';

export const PORT = Number(process.env.PORT || 8200);
export const HOST = process.env.HOST || '0.0.0.0';
export const CLIENT_DIST = path.join(PROJECT, 'client', 'dist');

export const DEFAULT_SETTINGS = {
  buffer_days: '6',
  deburr_occupy_machine: '0',
  duration_mode: 'linear',
  shift_minutes: '480',
  efficiency: '1',
};
