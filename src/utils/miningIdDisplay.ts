import { MiningResource, ProjectStatus, RefineCategory, ValueCreationLog } from '../types';
import { deriveProjectStatus, isProjectWritable } from './projectStatus';
import { formatProjectStatusLabel } from './statusDisplay';
import { calculateRawInputMineralOccupancy } from './mineralOccupancy';

export type MiningIdTrackInput =
  | RefineCategory
  | '收款'
  | '产值'
  | 'revenue'
  | 'value'
  | 'Revenue'
  | 'Value'
  | null
  | undefined;

export interface MiningIdOptionView {
  id: string;
  trackLabel: '收款' | '产值' | null;
  statusEnum: ProjectStatus;
  statusLabel: string;
  isWritable: boolean;
  isFull: boolean;
  remaining?: number;
  remark: string;
  remarkDisplay: string;
  labelText: string;
}

export interface BuildMiningIdOptionViewOptions {
  /** 业务轨（收款 / 产值）；无轨场景传 undefined 或 null */
  track?: MiningIdTrackInput;
  /** 用于按本轨计算已满态的流水列表；未传或无轨时不判已满 */
  logs?: ValueCreationLog[];
  /** 是否检查本轨已满态（默认在有轨且传入 logs 时为 true） */
  checkFull?: boolean;
}

export function normalizeMiningTrackLabel(track?: MiningIdTrackInput): '收款' | '产值' | null {
  if (!track) return null;
  if (track === RefineCategory.Revenue) return '收款';
  if (track === RefineCategory.Value) return '产值';
  const raw = String(track).trim().toLowerCase();
  if (raw === '收款' || raw === 'revenue') {
    return '收款';
  }
  if (raw === '产值' || raw === 'value') {
    return '产值';
  }
  return null;
}

/**
 * 提取项目摘要：优先 description 列，兼容 payload.description / payload.remark / payload.remarks / remark / remarks
 */
export function extractMiningRemark(resource?: MiningResource | null): string {
  if (!resource) return '';
  const raw = resource as unknown as Record<string, any>;
  const candidate =
    resource.description ??
    raw?.payload?.description ??
    raw?.payload?.remark ??
    raw?.payload?.remarks ??
    raw?.remark ??
    raw?.remarks ??
    '';
  if (candidate === null || candidate === undefined) return '';
  return String(candidate).trim();
}

/**
 * 统一读模纯文本拼装（供 option / title / toast 使用，严禁写入提交 payload 或数据库）
 * 规范：{项目编号} | {收款|产值}? | {项目状态} | [已满]? | {摘要|—}
 */
export function formatMiningIdLabelText(
  view: Pick<MiningIdOptionView, 'id' | 'trackLabel' | 'statusLabel' | 'isFull' | 'remarkDisplay'>
): string {
  const parts: string[] = [view.id];
  if (view.trackLabel) {
    parts.push(view.trackLabel);
  }
  parts.push(view.statusLabel);
  if (view.isFull) {
    parts.push('[已满]');
  }
  parts.push(view.remarkDisplay);
  return parts.join(' | ');
}

/**
 * 项目编号选择器 SSOT 读模构建函数
 * - 生命周期判定统一走 deriveProjectStatus / isProjectWritable
 * - 状态展示统一走 formatProjectStatusLabel（运营中 / 静置中 / 已封存，严禁展示裸枚举）
 * - 已满态：有轨且传入 logs 且仍可写时，按 calculateRawInputMineralOccupancy 判定本轨剩余可录 <= 0
 */
export function buildMiningIdOptionView(
  resource: MiningResource,
  opts?: BuildMiningIdOptionViewOptions
): MiningIdOptionView {
  const id = String(resource.id || '').trim();
  const trackLabel = normalizeMiningTrackLabel(opts?.track);
  const { status: statusEnum } = deriveProjectStatus(resource);
  const statusLabel = formatProjectStatusLabel(statusEnum);
  const isWritable = isProjectWritable(resource);

  let isFull = false;
  let remaining: number | undefined;

  if (trackLabel && Array.isArray(opts?.logs) && opts?.checkFull !== false) {
    const occ = calculateRawInputMineralOccupancy(resource, opts.logs);
    remaining = trackLabel === '产值' ? occ.maxAllowedValue : occ.maxAllowedRevenue;
    isFull = isWritable && remaining <= 0;
  }

  const remark = extractMiningRemark(resource);
  const remarkDisplay = remark || '—';

  const base = {
    id,
    trackLabel,
    statusEnum,
    statusLabel,
    isWritable,
    isFull,
    remaining,
    remark,
    remarkDisplay,
  };

  return {
    ...base,
    labelText: formatMiningIdLabelText(base),
  };
}
