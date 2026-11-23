// 零件号 / 机台序列号 / 设备功能 归一化（纯函数，可单测）

/** 取 7 位零件号，如 1001824_D052339.STEP(R02-A) -> 1001824 */
export function partNo7(v) {
  const m = String(v || '').match(/^\s*(\d{7})/);
  return m ? m[1] : null;
}

/** 剥离机台别名：1198658（小1） -> 1198658 ；同时返回别名 */
export function splitSerial(v) {
  const s = String(v || '').trim();
  const m = s.match(/^(.*?)[（(](.*?)[）)]\s*$/);
  if (!m) return { serial: s.replace(/\s+/g, ''), alias: null };
  return { serial: m[1].replace(/\s+/g, ''), alias: m[2].trim() || null };
}

const CN_NUM = { 一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6' };

/**
 * 解析"设备功能"为可比较的分组：
 *   3 / 三轴            -> [[3]]
 *   3+5 / 三轴+五轴      -> [[3,5]]
 *   3+4/3+5             -> [[3,4],[3,5]]   （任一满足）
 *   车铣复合 / VMC850    -> null（交给字典）
 */
export function parseFunc(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let s = raw.replace(/[\s\u3000]/g, '');
  for (const [cn, ar] of Object.entries(CN_NUM)) s = s.replaceAll(cn, ar);
  s = s.replace(/轴/g, '');

  const alternatives = [];
  for (const alt of s.split('/')) {
    const nums = alt.split('+').map((x) => x.trim()).filter(Boolean);
    if (!nums.length) continue;
    if (!nums.every((x) => /^\d+$/.test(x))) return null; // 含中文/字母型号，走字典
    alternatives.push([...new Set(nums.map(Number))].sort((a, b) => a - b));
  }
  return alternatives.length ? alternatives : null;
}

/** 机台功能 -> 具备的轴数集合 {3,5} */
export function machineAxes(text) {
  const alts = parseFunc(text);
  if (!alts) return null;
  return new Set(alts[0]);
}

/** 工序要求的任一组合是否被机台满足 */
export function funcMatch(opAlts, axes) {
  if (!opAlts || !axes) return false;
  return opAlts.some((group) => group.every((n) => axes.has(n)));
}

/** 组合的稳定键，用于入库/字典：[[3],[5]] -> "3" / [[3,5]] -> "3+5" / 多组 -> "3+4|3+5" */
export function funcKey(alts) {
  if (!alts) return null;
  return alts.map((g) => g.join('+')).join('|');
}
