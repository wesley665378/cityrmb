export interface RevokeConsumeActor {
  id: string;
  userId?: string;
  name: string;
  role: string;
  userStatus?: string;
}

export interface RevokeConsumeParams {
  billId: string;
  revokeReason: string;
  actor: RevokeConsumeActor;
}

export interface RevokeConsumeResult {
  log: Record<string, any>;
  resource: Record<string, any> | null;
  snapshot: Record<string, any> | null;
  recalibratedLogs: Array<Record<string, any>>;
  auditTrailId: string;
  revokedAmount: number;
  affectedMiningId: string;
  affectedCollectorId: string;
}

export interface RevokeConsumeMockStore {
  logs: Array<Record<string, any>>;
  users: Array<Record<string, any>>;
  resources: Array<Record<string, any>>;
  jzfp: Array<Record<string, any>>;
  snapshots: Array<Record<string, any>>;
  xtczrz: Array<Record<string, any>>;
}

export interface RevokeConsumeDeps {
  getPool: () => Promise<any>;
  mockStore: RevokeConsumeMockStore;
  getResourceWithSnapshot: (db: any, miningId?: string) => Promise<{ resource: any; snapshot: any }>;
  recalibrateMiningLogsServer: (db: any, miningId?: string) => Promise<any[]>;
}

export class RevokeConsumeError extends Error {
  statusCode: number;

  constructor(message: string, statusCode: number = 400) {
    super(message);
    this.name = 'RevokeConsumeError';
    this.statusCode = statusCode;
  }
}

const CONFIRMED_STATUSES = new Set(['已确权', 'Confirmed']);
const PENDING_STATUS_LABEL = '待确权';
const REVOKE_ACTION_LABEL = '撤销消耗确权';

/**
 * 权限校验：仅允许确权专用账号（npcxie）执行消耗确权撤销
 */
export function isAuthorizedRevokeActor(actor: RevokeConsumeActor | null | undefined): boolean {
  if (!actor || actor.userStatus === 'inactive') return false;
  return (
    actor.role === 'npcxie' ||
    actor.id === 'npcxie' ||
    actor.userId === 'npcxie'
  );
}

/**
 * 校验单据是否属于动态消耗口径
 */
function isConsumptionRecord(row: Record<string, any>): boolean {
  if (!row) return false;
  if (row.confirmationType === '消耗确权' || row.confirmationType === '手动确权') return true;
  if (Boolean(row.consumptionType)) return true;
  if (row.type === 'NonEffectiveHours' || row.type === '非有效工时') return true;
  if (row.miningId === 'FXDC' || row.miningId === 'SYSTEM_DEDUCTION') return true;
  if (row.confirmationType === '收款确权' || row.confirmationType === '联动确权') return false;
  const costCat = row.costCategory || row.cost_category;
  if (costCat && ['A', 'B', 'C', 'D'].includes(String(costCat))) return true;
  if (Number(row.dynamicCost ?? row.dynamic_cost ?? 0) > 0) return true;
  return false;
}

function resolveRevokedAmount(row: Record<string, any>): number {
  const raw = row.dynamicCost ?? row.dynamic_cost ?? row.verifiedAmount ?? row.amount ?? 0;
  return Math.abs(Math.round(Number(raw) || 0));
}

function resolveCollectorId(row: Record<string, any>): string {
  return String(
    row.recordedCollectorId ??
      row.recorded_collector_id ??
      row.collectorId ??
      row.collector_id ??
      row.rankId ??
      row.rank_id ??
      ''
  ).trim();
}

function resolveBusinessMonth(row: Record<string, any>): string {
  if (typeof row.month === 'string' && /^\d{4}-\d{2}$/.test(row.month)) {
    return row.month;
  }
  const bizDate = String(row.businessDate ?? row.business_date ?? '');
  if (/^\d{4}-\d{2}/.test(bizDate)) {
    return bizDate.slice(0, 7);
  }
  const ts = Number(row.timestamp || Date.now());
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function generateAuditTrailId(): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `XTCZRZ-${Date.now()}-${rand}`;
}

async function getTableColumns(db: any, tableName: string): Promise<Set<string>> {
  const ALLOWED_TABLES = new Set([
    'dtcb',
    'logs',
    'users',
    'mining_resources',
    'jzfp',
    'value_efficiency_snapshots',
    'XTCZRZ',
  ]);
  if (!ALLOWED_TABLES.has(tableName)) {
    return new Set();
  }
  try {
    const [tables]: any = await db.execute('SHOW TABLES LIKE ?', [tableName]);
    if (!tables || tables.length === 0) return new Set();
    const [cols]: any = await db.execute(`SHOW COLUMNS FROM \`${tableName}\``);
    return new Set((cols || []).map((c: any) => String(c.Field)));
  } catch {
    return new Set();
  }
}

/**
 * 在事务开启前幂等确保 XTCZRZ 审计表存在（避免 MySQL 事务内 DDL 触发隐式提交）
 */
async function ensureXtczrzTable(db: any): Promise<void> {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS XTCZRZ (
      id VARCHAR(128) PRIMARY KEY,
      operator_id VARCHAR(128) NOT NULL,
      operator_name VARCHAR(128) NOT NULL,
      target_bill_id VARCHAR(128) NOT NULL,
      action VARCHAR(64) NOT NULL,
      revoke_reason TEXT NOT NULL,
      before_status VARCHAR(64),
      after_status VARCHAR(64),
      amount DOUBLE DEFAULT 0,
      mining_id VARCHAR(128),
      collector_id VARCHAR(128),
      created_at BIGINT NOT NULL,
      INDEX idx_xtczrz_bill (target_bill_id),
      INDEX idx_xtczrz_created (created_at)
    )
  `);
}

/**
 * 在当前数据库事务连接内，重算关联项目的 B2/C 权重并同步回写已确权/入库创造流水
 */
async function recalibrateMiningLogsInTx(
  conn: any,
  miningId: string,
  hasDtcbTable: boolean,
  logsCols: Set<string>
): Promise<Array<Record<string, any>>> {
  if (!miningId || miningId === 'SYSTEM_DEDUCTION' || miningId === 'FXDC' || miningId === '统筹池') {
    return [];
  }

  const [resRows]: any = await conn.execute(
    'SELECT * FROM mining_resources WHERE id = ? FOR UPDATE',
    [miningId]
  );
  if (!resRows || resRows.length === 0) return [];
  const resource = resRows[0];

  const [logRows]: any = await conn.execute(
    'SELECT * FROM logs WHERE miningId = ? FOR UPDATE',
    [miningId]
  );
  const allLogs: Array<Record<string, any>> = Array.isArray(logRows) ? [...logRows] : [];

  // 若独立存在 dtcb 业务表，合并其中有效消耗记录（按 id 去重，以 dtcb 为准）
  if (hasDtcbTable) {
    try {
      const [dtcbRows]: any = await conn.execute(
        'SELECT * FROM dtcb WHERE miningId = ? FOR UPDATE',
        [miningId]
      );
      if (Array.isArray(dtcbRows) && dtcbRows.length > 0) {
        const dtcbMap = new Map(dtcbRows.map((r: any) => [String(r.id), r]));
        for (let i = 0; i < allLogs.length; i++) {
          const hit = dtcbMap.get(String(allLogs[i].id));
          if (hit) {
            allLogs[i] = { ...allLogs[i], ...hit };
            dtcbMap.delete(String(allLogs[i].id));
          }
        }
        for (const extra of dtcbMap.values()) {
          allLogs.push(extra);
        }
      }
    } catch {
      // 若 dtcb 表无 miningId 列则仅按 logs 口径计算
    }
  }

  const revCap = Number(resource.initialRevenueCapacity || resource.revenueCapacity || 0);
  const valCap = Number(resource.initialValueCapacity || resource.valueCapacity || 0);

  const isEffectiveStatus = (st: unknown) =>
    st === '已确权' || st === 'Confirmed' || st === 'Approved' || st === '入库';

  const b2Cost = allLogs
    .filter(
      (l) =>
        (l.costCategory === 'B' || l.cost_category === 'B') &&
        (l.valueConsumptionMode === 'B2' || l.value_consumption_mode === 'B2') &&
        isEffectiveStatus(l.status)
    )
    .reduce(
      (sum, l) =>
        sum +
        (l.dynamicCost !== undefined && l.dynamicCost !== null
          ? Number(l.dynamicCost)
          : Number(l.amount) || 0),
      0
    );

  const cCost = allLogs
    .filter((l) => (l.costCategory === 'C' || l.cost_category === 'C') && isEffectiveStatus(l.status))
    .reduce(
      (sum, l) =>
        sum +
        (l.dynamicCost !== undefined && l.dynamicCost !== null
          ? Number(l.dynamicCost)
          : Number(l.amount) || 0),
      0
    );

  const cWeightRev = revCap > 0 ? Math.max(0, (revCap - cCost) / revCap) : 1;
  const cWeightVal = valCap > 0 ? Math.max(0, (valCap - cCost) / valCap) : 1;
  const b2Weight = valCap > 0 ? Math.max(0, (valCap - b2Cost) / valCap) : 1;

  const recalibratedLogs: Array<Record<string, any>> = [];
  const hasB2RatioCol = logsCols.has('b2ClassRatio');
  const hasRawAmountCol = logsCols.has('rawAmount');

  for (const log of logRows || []) {
    if (
      log.costCategory === 'C' ||
      log.costCategory === 'A' ||
      (log.costCategory === 'B' && log.valueConsumptionMode === 'B2')
    ) {
      continue;
    }
    if (!isEffectiveStatus(log.status)) continue;

    const isRev = log.category === 'Revenue' || log.category === '收款';
    const rawAmount =
      log.rawAmount !== undefined && log.rawAmount !== null
        ? Number(log.rawAmount)
        : Number(log.amount);
    const baseAmount = isRev
      ? log.rawAmount !== undefined && log.rawAmount !== null
        ? Number(log.rawAmount) * 0.933
        : Number(log.amount)
      : rawAmount;

    const weight = isRev ? cWeightRev : b2Weight * (cWeightVal < 1 ? cWeightVal : 1);
    const newAmount = Math.round(baseAmount * weight);
    const factor = isRev
      ? Number(resource.customRevenueFactor || 0.1)
      : Number(resource.customValueFactor || 0.1);
    const newNetValue = Math.round(newAmount * factor);

    const updatedLog = {
      ...log,
      rawAmount,
      cClassRatio: isRev ? cWeightRev : cWeightVal,
      b2ClassRatio: isRev ? 1 : b2Weight,
      amount: newAmount,
      netValue: newNetValue,
    };

    const setClauses = ['cClassRatio = ?', 'amount = ?', 'netValue = ?'];
    const values: any[] = [updatedLog.cClassRatio, newAmount, newNetValue];
    if (hasRawAmountCol) {
      setClauses.push('rawAmount = ?');
      values.push(rawAmount);
    }
    if (hasB2RatioCol) {
      setClauses.push('b2ClassRatio = ?');
      values.push(updatedLog.b2ClassRatio);
    }
    values.push(log.id);

    await conn.execute(`UPDATE logs SET ${setClauses.join(', ')} WHERE id = ?`, values);
    recalibratedLogs.push(updatedLog);
  }

  return recalibratedLogs;
}

/**
 * 撤销消耗确权核心服务（事务原子回滚 + 冲销扣减 + XTCZRZ 审计留痕）
 * 与确权接口 PUT /api/audit 完全解耦。
 */
export async function revokeConsumeService(
  params: RevokeConsumeParams,
  deps: RevokeConsumeDeps
): Promise<RevokeConsumeResult> {
  const { actor } = params;

  // 1. 权限校验：仅允许确权专用账号（npcxie）
  if (!isAuthorizedRevokeActor(actor)) {
    throw new RevokeConsumeError('无权执行撤销确权操作，仅限财务确权专员（npcxie）操作', 403);
  }

  // 2. 参数校验
  const billId = typeof params.billId === 'string' ? params.billId.trim() : '';
  const revokeReason = typeof params.revokeReason === 'string' ? params.revokeReason.trim() : '';

  if (!billId || billId.length > 128) {
    throw new RevokeConsumeError('缺少有效的目标单号 (billId)', 400);
  }
  if (!revokeReason) {
    throw new RevokeConsumeError('撤销原因 (revokeReason) 为必填项，不能为空', 400);
  }
  if (revokeReason.length > 500) {
    throw new RevokeConsumeError('撤销原因长度不能超过 500 字', 400);
  }

  const now = Date.now();
  const auditTrailId = generateAuditTrailId();
  const db = await deps.getPool();

  // ========== 分支 A：真实 MySQL 数据库事务回滚 ==========
  if (db) {
    // 事务外幂等检查表与列，避免 DDL 导致事务隐式提交
    await ensureXtczrzTable(db);
    const [dtcbCols, logsCols, usersCols, jzfpCols, snapshotCols] = await Promise.all([
      getTableColumns(db, 'dtcb'),
      getTableColumns(db, 'logs'),
      getTableColumns(db, 'users'),
      getTableColumns(db, 'jzfp'),
      getTableColumns(db, 'value_efficiency_snapshots'),
    ]);

    const hasDtcbTable = dtcbCols.size > 0;
    const conn = await db.getConnection();

    try {
      await conn.beginTransaction();

      // 3.1 行锁查询单据（优先 dtcb，同时检查 logs）
      let dtcbRow: Record<string, any> | null = null;
      let logRow: Record<string, any> | null = null;

      if (hasDtcbTable) {
        const [dtcbRows]: any = await conn.execute('SELECT * FROM dtcb WHERE id = ? FOR UPDATE', [billId]);
        if (dtcbRows && dtcbRows.length > 0) {
          dtcbRow = { ...dtcbRows[0] };
        }
      }
      if (logsCols.size > 0) {
        const [logRows]: any = await conn.execute('SELECT * FROM logs WHERE id = ? FOR UPDATE', [billId]);
        if (logRows && logRows.length > 0) {
          logRow = { ...logRows[0] };
        }
      }

      const targetRow = dtcbRow || logRow;
      if (!targetRow) {
        throw new RevokeConsumeError(`未找到目标消耗单据 (#${billId})`, 404);
      }

      // 3.2 校验单据类别与当前状态必须为【已确权】
      if (!isConsumptionRecord(targetRow)) {
        throw new RevokeConsumeError('该单据不属于动态消耗单据，无法执行消耗撤销确权', 400);
      }

      const beforeStatus = String(targetRow.status || '');
      if (!CONFIRMED_STATUSES.has(beforeStatus)) {
        throw new RevokeConsumeError(
          `当前单据状态为「${beforeStatus || '未知'}」，仅允许撤销状态为「已确权」的消耗单据`,
          409
        );
      }

      // 3.3 更新业务表状态回滚为【待确权】，并清空财务凭证号与确权时间
      if (dtcbRow) {
        const dtcbSet: string[] = ['status = ?'];
        const dtcbVals: any[] = [PENDING_STATUS_LABEL];
        if (dtcbCols.has('finance_voucher_no')) dtcbSet.push('finance_voucher_no = NULL');
        if (dtcbCols.has('finance_confirm_time')) dtcbSet.push('finance_confirm_time = NULL');
        if (dtcbCols.has('confirmedAt')) dtcbSet.push('confirmedAt = NULL');
        dtcbVals.push(billId);
        await conn.execute(`UPDATE dtcb SET ${dtcbSet.join(', ')} WHERE id = ?`, dtcbVals);
      }

      if (logRow) {
        const logSet: string[] = ['status = ?'];
        const logVals: any[] = [PENDING_STATUS_LABEL];
        if (logsCols.has('finance_voucher_no')) logSet.push('finance_voucher_no = NULL');
        if (logsCols.has('finance_confirm_time')) logSet.push('finance_confirm_time = NULL');
        if (logsCols.has('confirmedAt')) logSet.push('confirmedAt = NULL');
        logVals.push(billId);
        await conn.execute(`UPDATE logs SET ${logSet.join(', ')} WHERE id = ?`, logVals);
      }

      // 3.4 冲销扣减：个人成本包、历史欠产包及月度/年度快照
      const revokedAmount = resolveRevokedAmount(targetRow);
      const collectorId = resolveCollectorId(targetRow);
      const miningId = String(targetRow.miningId ?? targetRow.mining_id ?? '').trim();
      const bizMonth = resolveBusinessMonth(targetRow);
      const debtOffsetAmount = Math.abs(
        Math.round(Number(targetRow.historyDebtOffset ?? targetRow.history_debt_offset ?? 0))
      );

      if (collectorId && revokedAmount > 0) {
        // 3.4a 若 users 表维护了个人成本包 / 历史欠产包冗余余额字段，则事务内冲销恢复
        const userSetClauses: string[] = [];
        const userValues: any[] = [];
        if (usersCols.has('personal_cost_package')) {
          userSetClauses.push('personal_cost_package = GREATEST(0, COALESCE(personal_cost_package, 0) - ?)');
          userValues.push(revokedAmount);
        } else if (usersCols.has('costPackage')) {
          userSetClauses.push('costPackage = GREATEST(0, COALESCE(costPackage, 0) - ?)');
          userValues.push(revokedAmount);
        }

        if (debtOffsetAmount > 0) {
          if (usersCols.has('history_debt_package')) {
            userSetClauses.push('history_debt_package = COALESCE(history_debt_package, 0) + ?');
            userValues.push(debtOffsetAmount);
          } else if (usersCols.has('historyDebt')) {
            userSetClauses.push('historyDebt = COALESCE(historyDebt, 0) + ?');
            userValues.push(debtOffsetAmount);
          }
        }

        if (userSetClauses.length > 0) {
          userValues.push(collectorId);
          await conn.execute(
            `UPDATE users SET ${userSetClauses.join(', ')} WHERE id = ?`,
            userValues
          );
        }

        // 3.4b 同步冲销 jzfp（价值分配表）中的个人总成本与历史欠产包余额
        if (jzfpCols.size > 0 && jzfpCols.has('totalCost')) {
          const [jzfpRows]: any = await conn.execute(
            'SELECT * FROM jzfp WHERE userId = ? AND month = ? FOR UPDATE',
            [collectorId, bizMonth]
          );
          for (const jRow of jzfpRows || []) {
            const nextTotalCost = Math.max(0, Math.round(Number(jRow.totalCost || 0) - revokedAmount));
            const nextHistoryDebt =
              debtOffsetAmount > 0
                ? Math.round(Number(jRow.historyDebt || 0) + debtOffsetAmount)
                : Math.max(0, Math.round(Number(jRow.historyDebt || 0) - revokedAmount));
            const nextNetBonus = Math.round(Number(jRow.totalIncome || 0) - nextTotalCost);
            await conn.execute(
              'UPDATE jzfp SET totalCost = ?, historyDebt = ?, netBonus = ?, timestamp = ? WHERE id = ?',
              [nextTotalCost, nextHistoryDebt, nextNetBonus, now, jRow.id]
            );
          }
        }

        // 3.4c 同步冲销 value_efficiency_snapshots 成本快照
        if (snapshotCols.size > 0 && snapshotCols.has('monthlyCost')) {
          await conn.execute(
            `UPDATE value_efficiency_snapshots
             SET monthlyCost = GREATEST(0, COALESCE(monthlyCost, 0) - ?),
                 yearlyCost = GREATEST(0, COALESCE(yearlyCost, 0) - ?),
                 timestamp = ?
             WHERE userId = ? AND filterMonth = ?`,
            [revokedAmount, revokedAmount, now, collectorId, bizMonth]
          );
        }
      }

      // 3.5 触发关联矿山/项目 B2 权重重算恢复（在同一个数据库事务内）
      const recalibratedLogs = await recalibrateMiningLogsInTx(
        conn,
        miningId,
        hasDtcbTable,
        logsCols
      );

      // 3.6 审计留痕：写入 XTCZRZ 表
      await conn.execute(
        `INSERT INTO XTCZRZ (
          id, operator_id, operator_name, target_bill_id, action, revoke_reason,
          before_status, after_status, amount, mining_id, collector_id, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          auditTrailId,
          actor.id,
          actor.name || actor.id,
          billId,
          REVOKE_ACTION_LABEL,
          revokeReason,
          beforeStatus,
          PENDING_STATUS_LABEL,
          revokedAmount,
          miningId,
          collectorId,
          now,
        ]
      );

      await conn.commit();

      const updatedLog = {
        ...targetRow,
        status: PENDING_STATUS_LABEL,
        confirmedAt: null,
        finance_voucher_no: null,
        finance_confirm_time: null,
      };

      // 同步更新本地内存镜像（若有）
      const mockIdx = deps.mockStore.logs.findIndex((l) => l.id === billId);
      if (mockIdx !== -1) {
        deps.mockStore.logs[mockIdx] = { ...deps.mockStore.logs[mockIdx], ...updatedLog };
      }

      const { resource, snapshot } = miningId
        ? await deps.getResourceWithSnapshot(db, miningId)
        : { resource: null, snapshot: null };

      return {
        log: updatedLog,
        resource,
        snapshot,
        recalibratedLogs,
        auditTrailId,
        revokedAmount,
        affectedMiningId: miningId,
        affectedCollectorId: collectorId,
      };
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  // ========== 分支 B：本地无外部 MySQL 时的内存原子回滚模式 ==========
  const mockIdx = deps.mockStore.logs.findIndex((l) => l && l.id === billId);
  if (mockIdx === -1) {
    throw new RevokeConsumeError(`未找到目标消耗单据 (#${billId})`, 404);
  }

  const targetRow = deps.mockStore.logs[mockIdx];
  if (!isConsumptionRecord(targetRow)) {
    throw new RevokeConsumeError('该单据不属于动态消耗单据，无法执行消耗撤销确权', 400);
  }

  const beforeStatus = String(targetRow.status || '');
  if (!CONFIRMED_STATUSES.has(beforeStatus)) {
    throw new RevokeConsumeError(
      `当前单据状态为「${beforeStatus || '未知'}」，仅允许撤销状态为「已确权」的消耗单据`,
      409
    );
  }

  const revokedAmount = resolveRevokedAmount(targetRow);
  const collectorId = resolveCollectorId(targetRow);
  const miningId = String(targetRow.miningId || '').trim();
  const bizMonth = resolveBusinessMonth(targetRow);

  const updatedLog = {
    ...targetRow,
    status: PENDING_STATUS_LABEL,
    confirmedAt: undefined,
    finance_voucher_no: null,
    finance_confirm_time: null,
  };
  deps.mockStore.logs[mockIdx] = updatedLog;

  if (collectorId && revokedAmount > 0) {
    for (const jRow of deps.mockStore.jzfp) {
      if (jRow && jRow.userId === collectorId && jRow.month === bizMonth) {
        jRow.totalCost = Math.max(0, Math.round(Number(jRow.totalCost || 0) - revokedAmount));
        jRow.historyDebt = Math.max(0, Math.round(Number(jRow.historyDebt || 0) - revokedAmount));
        jRow.netBonus = Math.round(Number(jRow.totalIncome || 0) - jRow.totalCost);
        jRow.timestamp = now;
      }
    }
    for (const snap of deps.mockStore.snapshots) {
      if (snap && snap.userId === collectorId && snap.filterMonth === bizMonth) {
        snap.monthlyCost = Math.max(0, Math.round(Number(snap.monthlyCost || 0) - revokedAmount));
        snap.yearlyCost = Math.max(0, Math.round(Number(snap.yearlyCost || 0) - revokedAmount));
        snap.timestamp = now;
      }
    }
  }

  const recalibratedLogs = miningId
    ? await deps.recalibrateMiningLogsServer(null, miningId)
    : [];

  deps.mockStore.xtczrz.push({
    id: auditTrailId,
    operator_id: actor.id,
    operator_name: actor.name || actor.id,
    target_bill_id: billId,
    action: REVOKE_ACTION_LABEL,
    revoke_reason: revokeReason,
    before_status: beforeStatus,
    after_status: PENDING_STATUS_LABEL,
    amount: revokedAmount,
    mining_id: miningId,
    collector_id: collectorId,
    created_at: now,
  });

  const { resource, snapshot } = miningId
    ? await deps.getResourceWithSnapshot(null, miningId)
    : { resource: null, snapshot: null };

  return {
    log: updatedLog,
    resource,
    snapshot,
    recalibratedLogs,
    auditTrailId,
    revokedAmount,
    affectedMiningId: miningId,
    affectedCollectorId: collectorId,
  };
}
