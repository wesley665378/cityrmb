import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { MiningResource, ValueCreationLog } from '../types';
import {
  buildMiningIdOptionView,
  MiningIdOptionView,
  MiningIdTrackInput,
} from '../utils/miningIdDisplay';

export interface MiningIdSelectProps {
  resources: MiningResource[];
  /** 仅绑定 resource.id（miningId），禁止传入或回写展示句 */
  value: string;
  onChange: (miningId: string) => void;
  /** 业务轨（收款 / 产值）；无轨场景省略 */
  track?: MiningIdTrackInput;
  /** 用于判定本轨是否已满的流水列表；未传时不判定已满 */
  logs?: ValueCreationLog[];
  /** 是否开启已满判定（默认有轨且有 logs 时为 true） */
  checkFull?: boolean;
  disabled?: boolean;
  required?: boolean;
  name?: string;
  placeholder?: string;
  emptyPlaceholder?: string;
  /** 是否在下拉顶部提供清空/全盘选项（如 Dashboard / Distribution） */
  allowClear?: boolean;
  clearOptionLabel?: string;
  /** 是否显示「按编号快速定位」辅助输入框（仅按 id 匹配，不按整句） */
  showQuickLocate?: boolean;
  errorBorder?: boolean;
  className?: string;
}

const MiningIdSegments: React.FC<{ view: MiningIdOptionView }> = ({ view }) => (
  <div className="flex items-center text-left min-w-0 flex-1 gap-1.5" title={view.labelText}>
    <span className="font-mono font-bold shrink-0">{view.id}</span>
    {view.trackLabel && (
      <>
        <span className="text-slate-400 shrink-0">|</span>
        <span className="shrink-0">{view.trackLabel}</span>
      </>
    )}
    <span className="text-slate-400 shrink-0">|</span>
    <span className="shrink-0">{view.statusLabel}</span>
    {view.isFull && (
      <>
        <span className="text-slate-400 shrink-0">|</span>
        <span className="text-rose-600 text-[11px] font-bold shrink-0">[已满]</span>
      </>
    )}
    <span className="text-slate-400 shrink-0">|</span>
    {view.remark ? (
      <span
        title={view.remark}
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold bg-blue-50 text-blue-600 border border-blue-200/60 truncate max-w-full"
      >
        {view.remark}
      </span>
    ) : (
      <span className="text-slate-400 shrink-0">—</span>
    )}
  </div>
);

/**
 * 全站共用项目编号选择器（SSOT 读模组件）
 * - 选中按钮与下拉行共用同一套 MiningIdSegments 读模
 * - 已满项灰显且不可点（保留在列表中）
 * - value 与 onChange 严格绑定 resource.id，禁止将展示句写入任何提交载荷
 */
export const MiningIdSelect: React.FC<MiningIdSelectProps> = ({
  resources,
  value,
  onChange,
  track,
  logs,
  checkFull,
  disabled = false,
  required = false,
  name,
  placeholder = '请选择项目编号...',
  emptyPlaceholder = '暂无可用项目',
  allowClear = false,
  clearOptionLabel,
  showQuickLocate = false,
  errorBorder = false,
  className = '',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const optionViews = useMemo<MiningIdOptionView[]>(() => {
    return (resources || [])
      .filter((r): r is MiningResource => Boolean(r && r.id))
      .map(r => buildMiningIdOptionView(r, { track, logs, checkFull }));
  }, [resources, track, logs, checkFull]);

  const selectedView = useMemo(() => {
    if (!value) return null;
    return optionViews.find(v => v.id === value) || null;
  }, [optionViews, value]);

  useEffect(() => {
    if (disabled && isOpen) {
      setIsOpen(false);
    }
  }, [disabled, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const handleQuickLocate = () => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return;
    // 仅按项目编号 id 匹配，不按整句搜索；优先精确匹配
    const exact = optionViews.find(v => v.id.toLowerCase() === q);
    const match = exact || optionViews.find(v => v.id.toLowerCase().includes(q));
    if (!match) {
      toast.error('未找到对应项目编号');
      return;
    }
    if (match.isFull) {
      toast.error(`项目 ${match.id} 当前轨已满，不可选择`);
      return;
    }
    onChange(match.id);
    setSearchTerm('');
    setIsOpen(false);
  };

  const emptyText = disabled ? placeholder : optionViews.length === 0 ? emptyPlaceholder : placeholder;

  return (
    <div ref={containerRef} className={`flex flex-col gap-2 relative w-full ${className}`}>
      {required && (
        <input
          type="text"
          name={name}
          value={value}
          required
          disabled={disabled}
          onChange={() => {}}
          className="sr-only"
          tabIndex={-1}
        />
      )}

      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (!disabled) setIsOpen(prev => !prev);
        }}
        title={selectedView ? selectedView.labelText : emptyText}
        className={`w-full min-h-[38px] bg-white border ${
          errorBorder ? 'border-rose-300' : 'border-slate-200'
        } rounded-md px-3 py-2 text-[13px] outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 transition-all font-bold text-slate-800 flex items-center justify-between gap-2 text-left ${
          disabled
            ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
            : 'cursor-pointer hover:border-slate-300'
        }`}
      >
        {selectedView && !disabled ? (
          <MiningIdSegments view={selectedView} />
        ) : (
          <span className="text-slate-400 font-normal truncate flex-1">{emptyText}</span>
        )}
        <span className="text-slate-400 text-xs shrink-0">{isOpen ? '▲' : '▼'}</span>
      </button>

      {isOpen && !disabled && (
        <div className="absolute top-full left-0 right-0 mt-1 z-50 bg-white border border-slate-200 rounded-md shadow-xl max-h-60 overflow-y-auto divide-y divide-slate-100">
          {allowClear && (
            <div
              role="option"
              aria-selected={value === ''}
              onClick={() => {
                onChange('');
                setIsOpen(false);
              }}
              className={`px-3 py-2 text-[13px] flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50 transition-colors ${
                value === '' ? 'bg-blue-50/60 font-bold text-blue-900' : 'text-slate-700'
              }`}
            >
              <span className="truncate">{clearOptionLabel || placeholder}</span>
              {value === '' && <span className="text-blue-600 text-xs font-bold shrink-0">✓</span>}
            </div>
          )}

          {optionViews.length === 0 ? (
            <div className="px-3 py-3 text-xs text-slate-400 text-center">{emptyPlaceholder}</div>
          ) : (
            optionViews.map(view => {
              const isSelected = value === view.id;
              return (
                <div
                  key={view.id}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={view.isFull}
                  onClick={() => {
                    if (view.isFull) return;
                    onChange(view.id);
                    setSearchTerm('');
                    setIsOpen(false);
                  }}
                  className={`px-3 py-2 text-[13px] flex items-center justify-between gap-2 transition-colors ${
                    view.isFull
                      ? 'opacity-50 cursor-not-allowed bg-slate-100 text-slate-500'
                      : isSelected
                        ? 'bg-blue-50/60 font-bold text-blue-900 cursor-pointer hover:bg-blue-50'
                        : 'text-slate-800 cursor-pointer hover:bg-slate-50'
                  }`}
                >
                  <MiningIdSegments view={view} />
                  {isSelected && <span className="text-blue-600 text-xs font-bold shrink-0">✓</span>}
                </div>
              );
            })
          )}
        </div>
      )}

      {showQuickLocate && !disabled && (
        <div className="flex items-center gap-2 w-full">
          <input
            type="text"
            placeholder="按编号快速定位..."
            title="输入项目编号进行快速定位"
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleQuickLocate();
              }
            }}
            className="flex-1 min-w-[120px] min-h-[32px] bg-slate-50/70 border border-slate-200 rounded px-2.5 py-1 text-xs outline-none focus:bg-white focus:border-slate-400 transition-all text-slate-700"
          />
          <button
            type="button"
            onClick={handleQuickLocate}
            className="min-h-[32px] px-2.5 py-1 bg-slate-100 text-slate-600 hover:bg-slate-200 border border-slate-200 rounded text-xs font-medium transition-colors whitespace-nowrap flex items-center shrink-0 cursor-pointer"
          >
            定位
          </button>
        </div>
      )}
    </div>
  );
};
