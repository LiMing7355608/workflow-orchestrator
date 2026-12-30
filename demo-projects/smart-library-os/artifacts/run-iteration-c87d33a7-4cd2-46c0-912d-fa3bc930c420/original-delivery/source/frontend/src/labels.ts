import type { CopyStatus, LoanStatus, MetricId, ReaderType } from './api'

export const READER_TYPE_LABEL: Record<ReaderType, string> = {
  student: '学生',
  staff: '教职工',
  public: '社会公众',
}

export const COPY_STATUS_LABEL: Record<CopyStatus, string> = {
  available: '在馆可借',
  on_loan: '借出中',
  lost: '遗失',
  damaged: '损坏',
  withdrawn: '已注销',
}

export const COPY_STATUS_TAG: Record<CopyStatus, 'success' | 'primary' | 'danger' | 'warning' | 'info'> = {
  available: 'success',
  on_loan: 'primary',
  lost: 'danger',
  damaged: 'warning',
  withdrawn: 'info',
}

export const LOAN_STATUS_LABEL: Record<LoanStatus, string> = {
  active: '在借',
  returned: '已归还',
  lost: '遗失终结',
}

export const LOAN_STATUS_TAG: Record<LoanStatus, 'warning' | 'success' | 'danger'> = {
  active: 'warning',
  returned: 'success',
  lost: 'danger',
}

export const METRIC_LABEL: Record<MetricId, string> = {
  copy_total: '馆藏册总数',
  copy_status_count: '册件状态分布',
  on_loan_copy_count: '在借册数',
  open_loan_count: '未结借阅数',
  loan_out_count: '借出册次',
  return_count: '归还册次',
  overdue_open_loan_count: '当前在借逾期笔数',
  overdue_open_reader_count: '当前逾期读者人数',
  overdue_returned_count: '逾期后归还册次',
  returned_on_time_count: '按期归还册次',
  active_reader_count: '活跃读者人数',
  reader_type_count: '读者类型人数',
  category_loan_count: '分类借出册次',
  on_loan_rate: '在借率',
  overdue_open_rate: '在借逾期率',
  return_on_time_rate: '按期归还率',
  loans_per_active_reader: '人均借出册次（活跃读者）',
  damaged_event_count: '损坏登记次数',
  lost_event_count: '遗失登记次数',
}

export const HEALTH_LABEL: Record<string, string> = {
  on_loan_rate: '在借率（在借册 / 馆藏册）',
  overdue_open_rate: '在借逾期率（当前逾期笔数 / 未结在借）',
  return_on_time_rate: '按期归还率（按期归还 / 归还册次）',
}

export const WEEKDAY_LABEL = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

export function readerTypeText(value: string | null | undefined): string {
  return (value && READER_TYPE_LABEL[value as ReaderType]) || value || '全部类型'
}

export function copyStatusText(value: string | null | undefined): string {
  return (value && COPY_STATUS_LABEL[value as CopyStatus]) || value || '未知状态'
}

export function formatRatio(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—（分母为 0）'
  return `${(value * 100).toFixed(2)}%`
}
