import { ValueCreationLog, RefineType, AuditStatus } from '../types';

/**
 * 判定消耗单状态是否属于已确权或已入库（含中英文枚举）
 */
export function isConfirmedOrApprovedDtcbStatus(status: unknown): boolean {
  const normalized = String(status ?? '').trim();
  const lower = normalized.toLowerCase();
  return (
    status === AuditStatus.Confirmed ||
    status === AuditStatus.Approved ||
    normalized === '已确权' ||
    normalized === '入库' ||
    normalized === '已入库' ||
    lower === 'confirmed' ||
    lower === 'approved'
  );
}

/**
 * 判定单条流水是否属于动态消耗 (dtcb)
 * 口径：confirmationType 为「消耗确权」或「手动确权」且 (dynamicCost>0 或 type 为非有效工时对冲)。
 * D 类有 dynamicCost 的仍进 dtcb。
 */
export function shouldPersistLogToDtcb(log?: ValueCreationLog | null): boolean {
  if (!log) return false;
  if (log.confirmationType !== '消耗确权' && log.confirmationType !== '手动确权') return false;
  const cost = Number(log.dynamicCost) || 0;
  const isNonEffective =
    log.type === RefineType.NonEffectiveHours ||
    (log.type as any) === 'NonEffectiveHours' ||
    (log.type as any) === '非有效工时' ||
    (log.type as any) === '非有效工时对冲';
  return cost > 0 || isNonEffective;
}

/**
 * 先按 shouldPersistLogToDtcb 判定，再排除「已确权」「入库」「Confirmed」「Approved」。
 * 该函数只用于识别不可放进工作区同步的消耗单，禁止把返回值写入 POST /api/workspace/sync 的 dtcb 字段。
 */
export function filterLogsForDtcbSync(logs: ValueCreationLog[]): ValueCreationLog[] {
  if (!logs || !Array.isArray(logs)) return [];
  return logs.filter(log => shouldPersistLogToDtcb(log) && !isConfirmedOrApprovedDtcbStatus(log.status));
}
