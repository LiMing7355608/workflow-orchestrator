"""固定种子顺序事件模拟数据生成器（IMPL-DATA / trial-data-experiments）。

用法（仓库根目录）::

    python -m experiments.data.generate_trial \\
        --seed 20261228 \\
        --as-of 2026-11-30T23:59:59+08:00 \\
        --output <独立数据库路径>

特性：
- 以原型 SQLite 模型 ``backend/trial_schema.sql`` 建表（含 11 张表、reader_loan_span
  触发器、loan.returned_on_time 生成列与 daily_loan_agg 按日聚合），写出的库可直接被
  ``backend.main:app``（环境变量 ``LIBRARY_DB_PATH``）与集成入口读取；
- 状态/流水/派生一致性：loan 插入触发 reader_loan_span 增量维护；daily_loan_agg 在装载
  事务内按明细重建，与后端 ``_bump_daily_agg`` 同口径；建索引后执行 ANALYZE；
- 以固定种子驱动自实现 SplitMix64（跨 Python 版本/平台一致的整数 PRNG），
  沿“入藏 → 注册 → 借出 → 归还 / 遗失 → 损坏 / 维修 / 注销”事件顺序推进；
- 当前册件状态由事件回放推导，不独立随机填写库存或图表数值；
- 默认窗 2023-12-01 至 2026-11-30（含），固定规模 10000 书目、50000 册件、
  20000 读者、300000 借阅；读者/作者/书名均显式标注“模拟”；
- 输出生成环境、核心表行数与规范化内容哈希（规则见 ``common.HASH_RULE``）、
  空筛选与零分母筛选清单；
- 支持显式种子、截止时刻（--as-of）与输出路径；默认不覆盖已存在文件（--force 显式覆盖）。
"""

from __future__ import annotations

import argparse
import bisect
import heapq
import json
import sqlite3
import sys
import time
from array import array
from datetime import date, datetime, timedelta
from pathlib import Path

from experiments.data import common

# ---------------------------------------------------------------------------
# 固定维度与业务参数（改动会改变数据内容，须同步提升 GENERATOR_VERSION）
# ---------------------------------------------------------------------------

DAY = 86400
HOUR = 3600
OPEN_START = 9 * HOUR
OPEN_END = 22 * HOUR
# 借出时段小时权重（09:00–21:59）
HOUR_WEIGHTS = [10, 12, 9, 6, 8, 11, 11, 10, 9, 10, 12, 10, 6]
HOUR_FIRST = 9
_HOUR_CUM: list[int] = []
_acc = 0
for _w in HOUR_WEIGHTS:
    _acc += _w
    _HOUR_CUM.append(_acc)
HOUR_TOTAL = _acc

ZONES: list[tuple[str, str]] = [
    ("Z01", "一层综合阅览区"),
    ("Z02", "二层社科阅览区"),
    ("Z03", "三层科技阅览区"),
    ("Z04", "四层文化与艺术阅览区"),
    ("Z05", "五层研讨区（待启用，无馆藏）"),
]

# category_id, name, zone_id, 基础热度权重, 主题名词（用于合成模拟书名）
CATEGORIES: list[tuple[str, str, str, int, tuple[str, ...]]] = [
    ("C01", "文学", "Z01", 14, ("文集", "小说集", "散文选", "诗稿", "故事集", "札记")),
    ("C02", "计算机与信息技术", "Z03", 12, ("编程实践", "系统导论", "数据技术", "网络基础", "算法笔记", "架构手记")),
    ("C03", "经济管理", "Z02", 8, ("管理导论", "经济观察", "金融笔记", "运营实践", "市场分析", "组织行为")),
    ("C04", "历史地理", "Z01", 7, ("通史讲义", "地方志略", "文明纪事", "地理图说", "考古手记", "人物志")),
    ("C05", "哲学宗教", "Z02", 4, ("哲学导论", "伦理札记", "思想史纲", "逻辑入门", "文化比较", "经典导读")),
    ("C06", "自然科学", "Z03", 6, ("物理通识", "化学基础", "生物图鉴", "天文观测", "数学之美", "地球科学")),
    ("C07", "工程技术", "Z03", 6, ("机械设计", "电路基础", "材料手册", "土木实践", "自动化导论", "能源技术")),
    ("C08", "艺术设计", "Z04", 5, ("设计构成", "色彩基础", "音乐鉴赏", "绘画技法", "摄影笔记", "平面创意")),
    ("C09", "语言学习", "Z04", 9, ("语法精讲", "口语训练", "阅读策略", "写作指南", "词汇手册", "翻译实践")),
    ("C10", "医学健康", "Z03", 5, ("健康常识", "临床概论", "护理手册", "营养指南", "公共卫生", "药理入门")),
    ("C11", "社会科学", "Z01", 6, ("社会学导论", "公共政策", "传播理论", "心理学基础", "法学通识", "研究方法")),
    ("C12", "教育考试", "Z02", 10, ("备考指南", "真题解析", "学习策略", "课程标准", "教育心理", "模拟试卷")),
]
CATEGORY_BY_ID = {c[0]: c for c in CATEGORIES}
ZONE_BY_ID = {z[0]: z[1] for z in ZONES}

TITLE_ADJECTIVES = (
    "星河", "远山", "微光", "深蓝", "静水", "长风", "朝露", "云帆", "青禾", "晨钟",
    "松风", "明月", "极光", "山海", "流年", "晴川", "若木", "白榆", "知秋", "望舒",
)
RESTRICT_REASONS = (
    "证件信息待核验（馆员登记）",
    "借阅违规待处理（馆员登记）",
    "长期未更新联系方式（馆员登记）",
)

# 月度总量因子（%）：学期高、寒暑假低，12 月/6 月考试周额外抬升由 HOLIDAY 表补充
MONTH_FACTOR = {1: 82, 2: 62, 3: 108, 4: 112, 5: 110, 6: 116, 7: 66, 8: 62, 9: 112, 10: 108, 11: 114, 12: 118}
# 周内因子（%）：周一至周日（周六高、周日低）
WEEKDAY_FACTOR = [105, 100, 100, 102, 96, 112, 78]
# 品类月度季节性（%），未列出的月份为 100
CATEGORY_MONTH_PCT: dict[str, dict[int, int]] = {
    "C01": {1: 125, 2: 120, 7: 130, 8: 125},
    "C02": {3: 120, 4: 115, 9: 110, 10: 115, 11: 120, 12: 125, 7: 80, 8: 75},
    "C09": {3: 125, 4: 120, 9: 125, 10: 115, 11: 105, 12: 130, 7: 75, 8: 70},
    "C12": {1: 90, 2: 85, 3: 105, 4: 110, 5: 135, 6: 140, 7: 60, 8: 55, 9: 105, 10: 110, 11: 135, 12: 140},
}

# 规模与事件参数
N_BOOKS = 10000
N_COPIES = 50000
N_READERS = 20000
N_LOANS = 300000
INITIAL_BOOKS = 6500
INITIAL_READERS = 12000
P_LOST_IN_LOAN = 0.0018
N_DAMAGE_EVENTS = 1200
N_REPAIR_EVENTS = 650
N_WITHDRAW_EVENTS = 1600
N_LOST_AVAILABLE_EVENTS = 120

# 数学常量
MASK64 = (1 << 64) - 1
GOLDEN64 = 0x9E3779B97F4A7C15

# 状态编码
ST_AVAILABLE = 1
ST_ON_LOAN = 2
ST_LOST = 3
ST_DAMAGED = 4
ST_WITHDRAWN = 5
CODE_TO_STATUS = {
    ST_AVAILABLE: "available",
    ST_ON_LOAN: "on_loan",
    ST_LOST: "lost",
    ST_DAMAGED: "damaged",
    ST_WITHDRAWN: "withdrawn",
}
CASCADE_CODE = {0: None, 1: "active", 2: "returned", 3: "lost"}
REASON_BY_CODE = {
    0: None,
    1: "馆员登记损坏",
    2: "维修完成恢复",
    3: "馆员注销（剔旧下架）",
    4: "馆员注销（破损报废）",
    5: "馆员注销（遗失核销）",
    6: "盘点遗失登记",
}

# 事件 kind
K_LOAN_SLOT = 1
K_DAMAGE = 2
K_REPAIR = 3
K_WITHDRAW = 4
K_LOST_AVAILABLE = 5
K_RETURN = 6
K_LOST_IN_LOAN = 7
K_REG_READER = 8
K_REG_COPY = 9


# ---------------------------------------------------------------------------
# 确定性 PRNG（SplitMix64）：跨 Python 版本/平台一致
# ---------------------------------------------------------------------------


class SplitMix64:
    __slots__ = ("state",)

    def __init__(self, seed: int) -> None:
        self.state = seed & MASK64

    def next_u64(self) -> int:
        self.state = (self.state + GOLDEN64) & MASK64
        z = self.state
        z = ((z ^ (z >> 30)) * 0xBF58476D1CE4E5B9) & MASK64
        z = ((z ^ (z >> 27)) * 0x94D049BB133111EB) & MASK64
        return (z ^ (z >> 31)) & MASK64

    def randbelow(self, n: int) -> int:
        """[0, n) 均匀整数（拒绝采样消除模偏差）。"""
        if n <= 1:
            return 0
        limit = (1 << 64) - ((1 << 64) % n)
        while True:
            value = self.next_u64()
            if value < limit:
                return value % n

    def random(self) -> float:
        return (self.next_u64() >> 11) * (1.0 / (1 << 53))

    def chance(self, p: float) -> bool:
        return self.random() < p


# ---------------------------------------------------------------------------
# 日历因子
# ---------------------------------------------------------------------------


def _build_holiday_map() -> dict[date, int]:
    """节假日/考试周因子表（%），区间重叠取最小值。"""
    ranges: list[tuple[date, date, int]] = []
    for year in (2024, 2025, 2026):
        ranges.append((date(year, 1, 1), date(year, 1, 1), 30))
    # 春节（除夕至初六，近似）
    ranges += [
        (date(2024, 2, 9), date(2024, 2, 17), 25),
        (date(2025, 1, 28), date(2025, 2, 4), 25),
        (date(2026, 2, 16), date(2026, 2, 22), 25),
    ]
    # 清明
    ranges += [
        (date(2024, 4, 4), date(2024, 4, 6), 50),
        (date(2025, 4, 4), date(2025, 4, 6), 50),
        (date(2026, 4, 4), date(2026, 4, 6), 50),
    ]
    # 劳动节
    ranges += [
        (date(2024, 5, 1), date(2024, 5, 5), 40),
        (date(2025, 5, 1), date(2025, 5, 5), 40),
        (date(2026, 5, 1), date(2026, 5, 5), 40),
    ]
    # 端午
    ranges += [
        (date(2024, 6, 8), date(2024, 6, 10), 50),
        (date(2025, 5, 31), date(2025, 6, 2), 50),
        (date(2026, 6, 19), date(2026, 6, 21), 50),
    ]
    # 中秋
    ranges += [
        (date(2024, 9, 15), date(2024, 9, 17), 50),
        (date(2025, 10, 6), date(2025, 10, 8), 40),
        (date(2026, 9, 25), date(2026, 9, 27), 50),
    ]
    # 国庆
    ranges += [
        (date(2024, 10, 1), date(2024, 10, 7), 35),
        (date(2025, 10, 1), date(2025, 10, 7), 35),
        (date(2026, 10, 1), date(2026, 10, 7), 35),
    ]
    # 考试周（12 月下旬、6 月下旬）
    ranges.append((date(2023, 12, 15), date(2023, 12, 31), 118))
    for year in (2024, 2025, 2026):
        ranges.append((date(year, 6, 15), date(year, 6, 30), 118))
        ranges.append((date(year, 12, 15), date(year, 12, 31), 118))
    mapping: dict[date, int] = {}
    for start, end, pct in ranges:
        cur = start
        while cur <= end:
            prev = mapping.get(cur, 100)
            mapping[cur] = min(prev, pct)
            cur += timedelta(days=1)
    return mapping


HOLIDAY_MAP = _build_holiday_map()


def holiday_pct(d: date) -> int:
    return HOLIDAY_MAP.get(d, 100)


def month_first_days(base_date: date, years_months: list[tuple[int, int]]) -> dict[tuple[int, int], int]:
    return {(y, m): (date(y, m, 1) - base_date).days for y, m in years_months}


# ---------------------------------------------------------------------------
# Fenwick 树（按权重抽样）
# ---------------------------------------------------------------------------


def bit_add(bit: list[int], index: int, delta: int) -> None:
    n = len(bit)
    while index < n:
        bit[index] += delta
        index += index & -index


def bit_find(bit: list[int], target: int) -> int:
    """返回最小下标 i（1-based）使前缀和 > target（target ∈ [0, total)）。"""
    n = len(bit) - 1
    idx = 0
    step = 1 << (n.bit_length() - 1)
    while step:
        nxt = idx + step
        if nxt <= n and bit[nxt] <= target:
            idx = nxt
            target -= bit[nxt]
        step >>= 1
    return idx + 1


# ---------------------------------------------------------------------------
# 生成核心
# ---------------------------------------------------------------------------


def _format_day_list(base_date: date, count: int) -> list[str]:
    return [(base_date + timedelta(days=i)).isoformat() for i in range(count)]


def _allocate_daily_counts(
    base_date: date,
    last_day: int,
    cutoff_sec_in_last_day: int,
    total: int,
) -> list[int]:
    weights: list[int] = []
    for d in range(last_day + 1):
        cur = base_date + timedelta(days=d)
        w = MONTH_FACTOR[cur.month] * WEEKDAY_FACTOR[cur.weekday()] * holiday_pct(cur)
        avail_sec = OPEN_END - OPEN_START
        if d == last_day:
            limit_sec = cutoff_sec_in_last_day + 1  # cutoff 时刻那一秒仍可借出
            if limit_sec <= OPEN_START:
                avail_sec = 0
            elif limit_sec < OPEN_END:
                avail_sec = limit_sec - OPEN_START
        weights.append(w * avail_sec)
    total_w = sum(weights)
    if total_w <= 0:
        raise ValueError("可用时间窗为空，无法分配借出事件")
    counts = [total * w // total_w for w in weights]
    remainders = [total * w % total_w for w in weights]
    left = total - sum(counts)
    order = sorted(range(len(weights)), key=lambda i: (-remainders[i], i))
    for i in order[:left]:
        counts[i] += 1
    return counts


def _sample_time_in_day(rng: SplitMix64, day: int, end_sec: int) -> int:
    """在当日开馆区间 [OPEN_START, end_sec) 内按小时权重采样（09:00–21:59）。"""
    for _ in range(64):
        r = rng.randbelow(HOUR_TOTAL)
        idx = bisect.bisect_right(_HOUR_CUM, r)
        hour = HOUR_FIRST + idx
        minute = rng.randbelow(60)
        second = rng.randbelow(60)
        t_sec = hour * HOUR + minute * 60 + second
        if t_sec < end_sec:
            return day * DAY + t_sec
    # 极窄的截断区间（如 cutoff 落在某个小时的最后一两秒）回退为均匀采样
    return day * DAY + OPEN_START + rng.randbelow(max(1, end_sec - OPEN_START))


def _format_ts(day_strs: list[str], t: int) -> str:
    d, rem = divmod(t, DAY)
    hh, rem = divmod(rem, 3600)
    mm, ss = divmod(rem, 60)
    return f"{day_strs[d]}T{hh:02d}:{mm:02d}:{ss:02d}+08:00"


def _simulate(
    seed: int,
    base_date: date,
    last_day: int,
    cutoff_t: int,
    day_strs: list[str],
) -> dict:
    """顺序事件模拟，返回全部核心表数据（内存结构）。"""
    rng = SplitMix64(seed)
    n_books = N_BOOKS
    n_copies = N_COPIES
    n_readers = N_READERS
    cutoff_in_last_day = cutoff_t - last_day * DAY

    # ------------------------------------------------------------------ 书目 --
    n_cat = len(CATEGORIES)
    cat_ids = [c[0] for c in CATEGORIES]
    cat_names = [c[1] for c in CATEGORIES]
    cat_zone = [c[2] for c in CATEGORIES]
    cat_weight = [c[3] for c in CATEGORIES]
    cat_nouns = [c[4] for c in CATEGORIES]
    cat_cum: list[int] = []
    acc = 0
    for w in cat_weight:
        acc += w
        cat_cum.append(acc)
    cat_total_w = acc

    month_pct_table: list[list[int]] = []
    for c_idx, cid in enumerate(cat_ids):
        row = [100] * 13
        for m, pct in CATEGORY_MONTH_PCT.get(cid, {}).items():
            row[m] = pct
        month_pct_table.append(row)

    later_months = []
    for y in (2024, 2025, 2026):
        for m in range(1, 13):
            if y == 2026 and m > 10:
                continue
            later_months.append((y, m))
    month_first = month_first_days(base_date, later_months)
    acq_weights = [MONTH_FACTOR[m] for _, m in later_months]
    acq_cum: list[int] = []
    acc = 0
    for w in acq_weights:
        acc += w
        acq_cum.append(acc)
    acq_total = acc

    book_cat = array("B", [0]) * (n_books + 1)  # category index (0-based)
    book_base_w = array("I", [0]) * (n_books + 1)
    book_eff = array("I", [0]) * (n_books + 1)
    book_created_t = array("I", [0]) * (n_books + 1)
    book_copies = array("I", [1]) * (n_books + 1)
    book_copies[0] = 0
    book_titles: list[str] = [""] * (n_books + 1)
    book_authors: list[str] = [""] * (n_books + 1)
    book_years = array("H", [0]) * (n_books + 1)
    book_zone_idx = array("B", [0]) * (n_books + 1)  # zone index (0-based)

    for b in range(1, n_books + 1):
        c_idx = bisect.bisect_right(cat_cum, rng.randbelow(cat_total_w))
        book_cat[b] = c_idx
        factor = 0.25 + 2.5 * (rng.random() ** 2)
        if rng.chance(0.03):
            factor *= 2.5
        base_w = max(1, int(round(cat_weight[c_idx] * factor * 10)))
        book_base_w[b] = base_w

        adj = TITLE_ADJECTIVES[rng.randbelow(len(TITLE_ADJECTIVES))]
        noun = cat_nouns[c_idx][rng.randbelow(len(cat_nouns[c_idx]))]
        book_titles[b] = f"模拟{cat_names[c_idx]}·{adj}{noun}（{b:05d}）"
        book_authors[b] = f"模拟作者{rng.randbelow(1200) + 1:04d}"
        book_years[b] = 1998 + rng.randbelow(29)

        if b <= INITIAL_BOOKS:
            # 07:30:00 – 07:54:59，全部早于 09:00 首批借出
            book_created_t[b] = 7 * HOUR + 30 * 60 + rng.randbelow(1500)
        else:
            m_idx = bisect.bisect_right(acq_cum, rng.randbelow(acq_total))
            y, m = later_months[m_idx]
            day = rng.randbelow(28) + 1
            sec = 9 * HOUR + rng.randbelow(9 * HOUR)
            book_created_t[b] = (month_first[(y, m)] + day - 1) * DAY + sec

    # 馆藏册数量分布：每书目 1 册 + 40000 册按书目热度加权分配（热门书多册）
    extra = n_copies - n_books
    weight_cum: list[int] = []
    acc = 0
    for b in range(1, n_books + 1):
        acc += book_base_w[b]
        weight_cum.append(acc)
    weight_total = acc
    for _ in range(extra):
        b = bisect.bisect_right(weight_cum, rng.randbelow(weight_total)) + 1
        book_copies[b] += 1

    # 册件编号：按书目顺序连续编号
    copy_book = array("I", [0]) * (n_copies + 1)
    copy_reg_t = array("I", [0]) * (n_copies + 1)
    cid = 1
    for b in range(1, n_books + 1):
        count = book_copies[b]
        created = book_created_t[b]
        if b <= INITIAL_BOOKS:
            for k in range(count):
                copy_book[cid] = b
                copy_reg_t[cid] = created + 60 + (k * 900) // count
                cid += 1
        else:
            for k in range(count):
                copy_book[cid] = b
                copy_reg_t[cid] = created + 180 + k * 240
                cid += 1
    if cid != n_copies + 1:
        raise RuntimeError("册件编号分配错误")

    # 书目区域：每个分类归属一个阅览区（Z04 不收藏文学 C01，Z05 无馆藏，用于空筛选与零分母）
    for b in range(1, n_books + 1):
        book_zone_idx[b] = next(
            i for i, z in enumerate(ZONES) if z[0] == cat_zone[book_cat[b]]
        )

    # ------------------------------------------------------------------ 读者 --
    reader_t: list[int] = [0] * (n_readers + 1)
    reader_type: list[str] = [""] * (n_readers + 1)
    reader_limit = array("B", [0]) * (n_readers + 1)
    reader_w = array("H", [0]) * (n_readers + 1)
    reader_restricted = bytearray(n_readers + 1)
    reader_reason: list[str | None] = [None] * (n_readers + 1)

    def _draw_reader_attrs(is_later: bool) -> tuple[str, int, int, int, int, str | None]:
        u = rng.random()
        if is_later:
            rtype = "student" if u < 0.72 else ("staff" if u < 0.84 else "public")
        else:
            rtype = "student" if u < 0.58 else ("staff" if u < 0.80 else "public")
        limit = 10 if rtype == "student" else (20 if rtype == "staff" else 5)
        type_mult = 14 if rtype == "student" else (9 if rtype == "staff" else 6)
        v = rng.random()
        class_factor = 3.0 if v < 0.10 else (1.5 if v < 0.40 else 0.5)
        weight = max(1, int(round(type_mult * class_factor)))
        restricted = 1 if rng.random() < 0.015 else 0
        reason = RESTRICT_REASONS[rng.randbelow(len(RESTRICT_REASONS))] if restricted else None
        return rtype, limit, weight, restricted, type_mult, reason

    for r in range(1, INITIAL_READERS + 1):
        reader_t[r] = 7 * HOUR + 30 * 60 + (r - 1) * 4800 // INITIAL_READERS
        rtype, limit, weight, restricted, _, reason = _draw_reader_attrs(False)
        reader_type[r] = rtype
        reader_limit[r] = limit
        reader_w[r] = weight
        reader_restricted[r] = restricted
        reader_reason[r] = reason

    reg_month_weights = {1: 50, 2: 60, 3: 200, 4: 120, 5: 80, 6: 60, 7: 30, 8: 120, 9: 300, 10: 150, 11: 100, 12: 80}
    reg_months = later_months
    reg_weights = [reg_month_weights[m] for _, m in reg_months]
    reg_cum: list[int] = []
    acc = 0
    for w in reg_weights:
        acc += w
        reg_cum.append(acc)
    reg_total = acc
    later_specs = []
    for seq in range(n_readers - INITIAL_READERS):
        m_idx = bisect.bisect_right(reg_cum, rng.randbelow(reg_total))
        y, m = reg_months[m_idx]
        day = rng.randbelow(28) + 1
        t = (month_first[(y, m)] + day - 1) * DAY + 8 * HOUR + rng.randbelow(9 * HOUR)
        rtype, limit, weight, restricted, _, reason = _draw_reader_attrs(True)
        later_specs.append((t, seq, rtype, limit, weight, restricted, reason))
    later_specs.sort(key=lambda item: (item[0], item[1]))
    for offset, spec in enumerate(later_specs):
        r = INITIAL_READERS + 1 + offset
        t, _, rtype, limit, weight, restricted, reason = spec
        reader_t[r] = t
        reader_type[r] = rtype
        reader_limit[r] = limit
        reader_w[r] = weight
        reader_restricted[r] = restricted
        reader_reason[r] = reason

    # -------------------------------------------------------- 事件队列初始化 --
    events: list[tuple[int, int, int, int, int, int]] = []
    seq = 0

    def push(t: int, order: int, kind: int, a: int = 0, b: int = 0) -> None:
        nonlocal seq
        events.append((t, order, seq, kind, a, b))
        seq += 1

    # 注册事件（order=3：同一秒内排在借出/调整/归还之后，保证册件事件时间严格递增）
    for r in range(1, n_readers + 1):
        push(reader_t[r], 3, K_REG_READER, r)
    for c in range(1, n_copies + 1):
        push(copy_reg_t[c], 3, K_REG_COPY, c)

    # 库存调整事件（损坏 / 维修 / 注销 / 盘点遗失）
    def _rand_adjust_time(min_day: int, max_day: int) -> int:
        d = min_day + rng.randbelow(max_day - min_day + 1)
        return d * DAY + 9 * HOUR + rng.randbelow(9 * HOUR)

    for _ in range(N_DAMAGE_EVENTS):
        t = _rand_adjust_time(1, last_day)
        if t <= cutoff_t:
            push(t, 1, K_DAMAGE)
    for _ in range(N_REPAIR_EVENTS):
        t = _rand_adjust_time(min(60, last_day), last_day)
        if t <= cutoff_t:
            push(t, 1, K_REPAIR)
    for _ in range(N_WITHDRAW_EVENTS):
        t = _rand_adjust_time(min(30, last_day), last_day)
        if t <= cutoff_t:
            u = rng.random()
            source = 0 if u < 0.85 else (1 if u < 0.93 else 2)
            push(t, 1, K_WITHDRAW, source)
    for _ in range(N_LOST_AVAILABLE_EVENTS):
        t = _rand_adjust_time(min(7, last_day), last_day)
        if t <= cutoff_t:
            push(t, 1, K_LOST_AVAILABLE)

    # 借出时段事件（order=0）：按日权重做最大余数分配，恰好 300000 笔
    day_counts = _allocate_daily_counts(base_date, last_day, cutoff_in_last_day, N_LOANS)
    for d in range(last_day + 1):
        n_slots = day_counts[d]
        if n_slots <= 0:
            continue
        if d == last_day and cutoff_in_last_day + 1 < OPEN_END:
            end_sec = cutoff_in_last_day + 1
        else:
            end_sec = OPEN_END
        if end_sec <= OPEN_START:
            continue
        times = sorted(_sample_time_in_day(rng, d, end_sec) for _ in range(n_slots))
        for t in times:
            push(t, 0, K_LOAN_SLOT)

    heapq.heapify(events)

    # ------------------------------------------------------------ 运行态结构 --
    ST_REGISTERED_READER = bytearray(n_readers + 1)
    reader_active = array("H", [0]) * (n_readers + 1)
    reader_bit = [0] * (n_readers + 2)
    reader_total = 0

    copy_state = bytearray(n_copies + 1)
    copy_last_t = array("I", [0]) * (n_copies + 1)
    pos_in_book = array("i", [-1]) * (n_copies + 1)
    shelf: list[int] = []
    shelf_pos = array("i", [-1]) * (n_copies + 1)
    damaged: list[int] = []
    damaged_pos = array("i", [-1]) * (n_copies + 1)
    lost: list[int] = []
    lost_pos = array("i", [-1]) * (n_copies + 1)
    book_avail: list[list[int]] = [[] for _ in range(n_books + 1)]
    book_bit = [0] * (n_books + 2)
    book_total = 0

    loans_reader: array = array("I")
    loans_copy: array = array("I")
    loans_time: array = array("I")
    loans_returned: array = array("i")
    loans_status = bytearray()  # 0 active, 1 returned, 2 lost
    history: list[tuple[int, int, int, int, int, int, int]] = []

    # 初始化当月书目有效权重（2023-12）
    cur_month = base_date.month
    for b in range(1, n_books + 1):
        eff = max(1, book_base_w[b] * month_pct_table[book_cat[b]][cur_month] // 100)
        book_eff[b] = eff

    stats = {
        "loanSlots": N_LOANS,
        "skippedSlots": 0,
        "damageEvents": 0,
        "repairEvents": 0,
        "withdrawEvents": 0,
        "lostAvailableEvents": 0,
        "lostInLoanEvents": 0,
        "returnedEvents": 0,
        "orphanAdjustSkips": 0,
    }

    def apply_month(new_month: int) -> None:
        nonlocal book_total
        for b in range(1, n_books + 1):
            new_eff = max(1, book_base_w[b] * month_pct_table[book_cat[b]][new_month] // 100)
            diff = new_eff - book_eff[b]
            if diff:
                avail_count = len(book_avail[b])
                if avail_count:
                    delta = diff * avail_count
                    bit_add(book_bit, b, delta)
                    book_total += delta
                book_eff[b] = new_eff

    def shelf_remove(c: int) -> None:
        p = shelf_pos[c]
        last = shelf.pop()
        if p < len(shelf):
            shelf[p] = last
            shelf_pos[last] = p
        shelf_pos[c] = -1

    def shelf_add(c: int) -> None:
        shelf_pos[c] = len(shelf)
        shelf.append(c)

    def book_remove(c: int) -> None:
        nonlocal book_total
        b = copy_book[c]
        lst = book_avail[b]
        p = pos_in_book[c]
        last = lst.pop()
        if p < len(lst):
            lst[p] = last
            pos_in_book[last] = p
        pos_in_book[c] = -1
        delta = -book_eff[b]
        bit_add(book_bit, b, delta)
        book_total += delta

    def book_add(c: int) -> None:
        nonlocal book_total
        b = copy_book[c]
        pos_in_book[c] = len(book_avail[b])
        book_avail[b].append(c)
        delta = book_eff[b]
        bit_add(book_bit, b, delta)
        book_total += delta

    def simple_list_remove(lst: list[int], pos: array, c: int) -> None:
        p = pos[c]
        last = lst.pop()
        if p < len(lst):
            lst[p] = last
            pos[last] = p
        pos[c] = -1

    def simple_list_add(lst: list[int], pos: array, c: int) -> None:
        pos[c] = len(lst)
        lst.append(c)

    cur_day = -1
    heappop = heapq.heappop
    heappush = heapq.heappush

    while events:
        t, _order, _seq, kind, a, _b = heappop(events)

        if kind == K_LOAN_SLOT:
            day = t // DAY
            if day != cur_day:
                cur_day = day
                m = (base_date + timedelta(days=day)).month
                if m != cur_month:
                    apply_month(m)
                    cur_month = m
            if book_total <= 0 or reader_total <= 0:
                stats["skippedSlots"] += 1
                continue
            reader_idx = bit_find(reader_bit, rng.randbelow(reader_total))
            book_idx = bit_find(book_bit, rng.randbelow(book_total))
            avail_list = book_avail[book_idx]
            pick = rng.randbelow(len(avail_list))
            c = avail_list[pick]
            # 从书架与书目可用表移除
            book_remove(c)
            shelf_remove(c)

            reader_active[reader_idx] += 1
            if reader_active[reader_idx] >= reader_limit[reader_idx]:
                w = reader_w[reader_idx]
                bit_add(reader_bit, reader_idx, -w)
                reader_total -= w

            li = len(loans_reader)
            loans_reader.append(reader_idx)
            loans_copy.append(c)
            loans_time.append(t)
            loans_returned.append(-1)
            loans_status.append(0)
            copy_state[c] = ST_ON_LOAN
            copy_last_t[c] = t
            history.append((t, c, ST_AVAILABLE, ST_ON_LOAN, li + 1, 1, 0))

            # 决定该笔借阅结局：在借遗失 / 归还（含提前、按期、逾期）/ 截止时仍在借
            if rng.random() < P_LOST_IN_LOAN:
                lost_at = t + 2 * DAY + rng.randbelow(43 * DAY + 1)
                if lost_at <= cutoff_t:
                    heappush(events, (lost_at, 2, seq, K_LOST_IN_LOAN, li, 0))
                    seq += 1
            else:
                u2 = rng.random()
                if u2 < 0.40:
                    days = 1 + rng.randbelow(6)
                elif u2 < 0.80:
                    days = 7 + rng.randbelow(8)
                elif u2 < 0.95:
                    days = 15 + rng.randbelow(14)
                else:
                    days = 29 + rng.randbelow(40)
                delta = rng.randbelow(12 * HOUR + 1) - 6 * HOUR
                rt = t + days * DAY + delta
                if rt < t + 1800:
                    rt = t + 1800
                # 归还时刻限制在 08:00:00–23:59:59（+08:00）：避免 SQLite date(returned_at)（UTC）
                # 与 date(returned_at,'+08:00') 在 00:00–07:59 落到不同日历日的口径歧义，
                # 使原型 schema 的 returned_on_time 生成列、daily_loan_agg 与契约业务日期口径一致。
                _day_idx, _sec = divmod(rt, DAY)
                if _sec < 8 * HOUR:
                    rt = _day_idx * DAY + 8 * HOUR
                if rt <= cutoff_t:
                    heappush(events, (rt, 2, seq, K_RETURN, li, 0))
                    seq += 1

        elif kind == K_REG_COPY:
            c = a
            copy_state[c] = ST_AVAILABLE
            copy_last_t[c] = t
            shelf_add(c)
            book_add(c)

        elif kind == K_REG_READER:
            r = a
            ST_REGISTERED_READER[r] = 1
            if not reader_restricted[r]:
                w = reader_w[r]
                bit_add(reader_bit, r, w)
                reader_total += w

        elif kind == K_RETURN:
            li = a
            c = loans_copy[li]
            r = loans_reader[li]
            loans_status[li] = 1
            loans_returned[li] = t
            copy_state[c] = ST_AVAILABLE
            copy_last_t[c] = t
            shelf_add(c)
            book_add(c)
            history.append((t, c, ST_ON_LOAN, ST_AVAILABLE, li + 1, 2, 0))
            stats["returnedEvents"] += 1
            reader_active[r] -= 1
            if reader_active[r] == reader_limit[r] - 1:
                w = reader_w[r]
                bit_add(reader_bit, r, w)
                reader_total += w

        elif kind == K_LOST_IN_LOAN:
            li = a
            c = loans_copy[li]
            r = loans_reader[li]
            loans_status[li] = 2
            copy_state[c] = ST_LOST
            copy_last_t[c] = t
            simple_list_add(lost, lost_pos, c)
            history.append((t, c, ST_ON_LOAN, ST_LOST, li + 1, 3, 0))
            stats["lostInLoanEvents"] += 1
            reader_active[r] -= 1
            if reader_active[r] == reader_limit[r] - 1:
                w = reader_w[r]
                bit_add(reader_bit, r, w)
                reader_total += w

        elif kind == K_DAMAGE:
            picked = -1
            for _ in range(6):
                cand = shelf[rng.randbelow(len(shelf))]
                if copy_last_t[cand] < t:
                    picked = cand
                    break
            if picked < 0:
                stats["orphanAdjustSkips"] += 1
                continue
            c = picked
            shelf_remove(c)
            book_remove(c)
            copy_state[c] = ST_DAMAGED
            copy_last_t[c] = t
            simple_list_add(damaged, damaged_pos, c)
            history.append((t, c, ST_AVAILABLE, ST_DAMAGED, 0, 0, 1))
            stats["damageEvents"] += 1

        elif kind == K_REPAIR:
            if not damaged:
                stats["orphanAdjustSkips"] += 1
                continue
            picked = -1
            for _ in range(6):
                cand = damaged[rng.randbelow(len(damaged))]
                if copy_last_t[cand] < t:
                    picked = cand
                    break
            if picked < 0:
                stats["orphanAdjustSkips"] += 1
                continue
            c = picked
            simple_list_remove(damaged, damaged_pos, c)
            shelf_add(c)
            book_add(c)
            copy_state[c] = ST_AVAILABLE
            copy_last_t[c] = t
            history.append((t, c, ST_DAMAGED, ST_AVAILABLE, 0, 0, 2))
            stats["repairEvents"] += 1

        elif kind == K_WITHDRAW:
            preferred = a
            chosen = -1
            chosen_src = -1
            for src in (preferred, 0, 1, 2):
                if src == 0:
                    pool = shelf
                elif src == 1:
                    pool = damaged
                else:
                    pool = lost
                if not pool:
                    continue
                for _ in range(6):
                    cand = pool[rng.randbelow(len(pool))]
                    if copy_last_t[cand] < t:
                        chosen = cand
                        chosen_src = src
                        break
                if chosen >= 0:
                    break
            if chosen < 0:
                stats["orphanAdjustSkips"] += 1
                continue
            c = chosen
            if chosen_src == 0:
                from_state = ST_AVAILABLE
                reason_code = 3
                shelf_remove(c)
                book_remove(c)
            elif chosen_src == 1:
                from_state = ST_DAMAGED
                reason_code = 4
                simple_list_remove(damaged, damaged_pos, c)
            else:
                from_state = ST_LOST
                reason_code = 5
                simple_list_remove(lost, lost_pos, c)
            copy_state[c] = ST_WITHDRAWN
            copy_last_t[c] = t
            history.append((t, c, from_state, ST_WITHDRAWN, 0, 0, reason_code))
            stats["withdrawEvents"] += 1

        elif kind == K_LOST_AVAILABLE:
            picked = -1
            for _ in range(6):
                cand = shelf[rng.randbelow(len(shelf))]
                if copy_last_t[cand] < t:
                    picked = cand
                    break
            if picked < 0:
                stats["orphanAdjustSkips"] += 1
                continue
            c = picked
            shelf_remove(c)
            book_remove(c)
            copy_state[c] = ST_LOST
            copy_last_t[c] = t
            simple_list_add(lost, lost_pos, c)
            history.append((t, c, ST_AVAILABLE, ST_LOST, 0, 0, 6))
            stats["lostAvailableEvents"] += 1

    stats["loansCreated"] = len(loans_reader)
    stats["historyEvents"] = len(history)
    if stats["loansCreated"] != N_LOANS:
        raise RuntimeError(f"借阅生成数量 {stats['loansCreated']} != {N_LOANS}（skippedSlots={stats['skippedSlots']}）")

    return {
        "n_books": n_books,
        "n_copies": n_copies,
        "n_readers": n_readers,
        "book_cat": book_cat,
        "book_base_w": book_base_w,
        "book_created_t": book_created_t,
        "book_titles": book_titles,
        "book_authors": book_authors,
        "book_years": book_years,
        "book_zone_idx": book_zone_idx,
        "copy_book": copy_book,
        "copy_reg_t": copy_reg_t,
        "copy_state": copy_state,
        "copy_last_t": copy_last_t,
        "reader_t": reader_t,
        "reader_type": reader_type,
        "reader_limit": reader_limit,
        "reader_w": reader_w,
        "reader_restricted": reader_restricted,
        "reader_reason": reader_reason,
        "loans_reader": loans_reader,
        "loans_copy": loans_copy,
        "loans_time": loans_time,
        "loans_returned": loans_returned,
        "loans_status": loans_status,
        "history": history,
        "stats": stats,
        "day_strs": day_strs,
    }


# ---------------------------------------------------------------------------
# 空筛选 / 零分母候选核验
# ---------------------------------------------------------------------------


def _filter_loan_count(conn: sqlite3.Connection, query: dict, as_of: str) -> int:
    clauses = ["l.loan_at >= :startDate", "l.loan_at < :endDate", "l.loan_at <= :asOf"]
    params: dict = {
        "startDate": query["startDate"],
        "endDate": query["endDate"],
        "asOf": as_of,
    }
    if query.get("zoneId"):
        clauses.append("c.zone_id = :zoneId")
        params["zoneId"] = query["zoneId"]
    if query.get("categoryId"):
        clauses.append("b.category_id = :categoryId")
        params["categoryId"] = query["categoryId"]
    if query.get("readerType"):
        clauses.append("r.reader_type = :readerType")
        params["readerType"] = query["readerType"]
    sql = (
        "SELECT COUNT(DISTINCT l.loan_id) FROM loan l "
        "JOIN copy c ON c.copy_id = l.copy_id "
        "JOIN book b ON b.book_id = c.book_id "
        "JOIN reader r ON r.reader_id = l.reader_id "
        f"WHERE {' AND '.join(clauses)}"
    )
    return conn.execute(sql, params).fetchone()[0]


def _filter_copy_counts(conn: sqlite3.Connection, query: dict, as_of: str) -> dict:
    clauses = ["c.registered_at <= :asOf"]
    params: dict = {"asOf": as_of}
    if query.get("zoneId"):
        clauses.append("c.zone_id = :zoneId")
        params["zoneId"] = query["zoneId"]
    if query.get("categoryId"):
        clauses.append("b.category_id = :categoryId")
        params["categoryId"] = query["categoryId"]
    base = (
        "FROM copy c JOIN book b ON b.book_id = c.book_id "
        f"WHERE {' AND '.join(clauses)}"
    )
    total = conn.execute(f"SELECT COUNT(*) {base}", params).fetchone()[0]
    on_loan = conn.execute(f"SELECT COUNT(*) {base} AND c.status = 'on_loan'", params).fetchone()[0]
    return {"copyTotal": total, "onLoanCopyCount": on_loan}


def _build_empty_filters(conn: sqlite3.Connection, snapshot_date: str, cutoff_at: str) -> dict:
    end_date = common.end_date_for_snapshot(snapshot_date)
    candidates = [
        {
            "id": "EF-01",
            "query": {
                "startDate": common.WINDOW_START_DATE,
                "endDate": end_date,
                "zoneId": "Z04",
                "categoryId": "C01",
                "readerType": "student",
            },
            "note": "四层文化与艺术阅览区（Z04）不收藏文学类（C01）：合法组合，借出与馆藏均为空",
        },
        {
            "id": "EF-02",
            "query": {
                "startDate": common.WINDOW_START_DATE,
                "endDate": end_date,
                "zoneId": "Z05",
                "categoryId": "C01",
                "readerType": "staff",
            },
            "note": "五层研讨区（Z05，待启用无馆藏）：合法组合，借出与馆藏均为空",
        },
    ]
    verified: list[dict] = []
    for item in candidates:
        loans = _filter_loan_count(conn, item["query"], cutoff_at)
        copies = _filter_copy_counts(conn, item["query"], cutoff_at)
        verified.append(
            {
                **item,
                "expected": {"loanOutCount": 0, "detailTotal": 0, "copyTotal": 0},
                "verified": {
                    "loanOutCount": loans,
                    "detailTotal": loans,
                    "copyTotal": copies["copyTotal"],
                    "onLoanCopyCount": copies["onLoanCopyCount"],
                },
                "passed": loans == 0 and copies["copyTotal"] == 0,
            }
        )
    if not all(v["passed"] for v in verified):
        raise RuntimeError(f"空筛选候选未通过核验：{verified}")

    zero_query = {"zoneId": "Z05"}
    zero_counts = _filter_copy_counts(conn, zero_query, cutoff_at)
    zero_denominator = {
        "id": "ZD-01",
        "query": zero_query,
        "expected": {
            "copyTotal": 0,
            "onLoanCopyCount": 0,
            "onLoanRate": {"value": None, "numerator": 0, "denominator": 0},
        },
        "verified": {
            "copyTotal": zero_counts["copyTotal"],
            "onLoanCopyCount": zero_counts["onLoanCopyCount"],
            "onLoanRate": {
                "value": None if zero_counts["copyTotal"] == 0 else "non-zero-denominator",
                "numerator": zero_counts["onLoanCopyCount"],
                "denominator": zero_counts["copyTotal"],
            },
        },
        "passed": zero_counts["copyTotal"] == 0 and zero_counts["onLoanCopyCount"] == 0,
        "note": "零馆藏阅览区用于零分母（比率 value=null）与空态验收",
    }
    if not zero_denominator["passed"]:
        raise RuntimeError(f"零分母候选未通过核验：{zero_denominator}")
    return {"emptyFilters": verified, "zeroDenominator": zero_denominator}


# ---------------------------------------------------------------------------
# 数据库写入
# ---------------------------------------------------------------------------


def _insert_rows(conn: sqlite3.Connection, sql: str, rows, batch_size: int = 20000) -> int:
    batch: list = []
    total = 0
    for row in rows:
        batch.append(row)
        if len(batch) >= batch_size:
            conn.executemany(sql, batch)
            total += len(batch)
            batch.clear()
    if batch:
        conn.executemany(sql, batch)
        total += len(batch)
    return total


def generate_database(
    output: str | Path,
    *,
    seed: int = common.DEFAULT_SEED,
    as_of: str = common.DEFAULT_CUTOFF_AT,
    force: bool = False,
) -> dict:
    """生成正式规模合成库并返回清单摘要。"""
    started = time.perf_counter()
    if seed < 0:
        raise ValueError("seed 必须为非负整数")
    parsed_as_of, cutoff_at = common.parse_as_of(as_of)
    snapshot_date = parsed_as_of.date().isoformat()
    base_date = date.fromisoformat(common.WINDOW_START_DATE)
    snapshot_dt = date.fromisoformat(snapshot_date)
    last_day = (snapshot_dt - base_date).days
    end_date_excl = common.end_date_for_snapshot(snapshot_date)
    end_excl_iso = f"{end_date_excl}T00:00:00+08:00"
    cutoff_t = (
        last_day * DAY
        + parsed_as_of.hour * 3600
        + parsed_as_of.minute * 60
        + parsed_as_of.second
    )
    day_strs = _format_day_list(base_date, last_day + common.LOAN_PERIOD_DAYS + 4)

    out_path = Path(output)
    if out_path.exists() and not force:
        raise FileExistsError(f"目标库已存在，不会覆盖：{out_path}（如需覆盖请显式加 --force）")
    if out_path.exists() and force:
        out_path.unlink()
    if out_path.parent and not out_path.parent.exists():
        out_path.parent.mkdir(parents=True, exist_ok=True)

    data = _simulate(seed, base_date, last_day, cutoff_t, day_strs)

    n_books = data["n_books"]
    n_copies = data["n_copies"]
    n_readers = data["n_readers"]
    book_cat = data["book_cat"]
    book_titles = data["book_titles"]
    book_authors = data["book_authors"]
    book_years = data["book_years"]
    book_zone_idx = data["book_zone_idx"]
    book_created_t = data["book_created_t"]
    copy_book = data["copy_book"]
    copy_reg_t = data["copy_reg_t"]
    copy_state = data["copy_state"]
    copy_last_t = data["copy_last_t"]
    reader_t = data["reader_t"]
    reader_type = data["reader_type"]
    reader_limit = data["reader_limit"]
    reader_restricted = data["reader_restricted"]
    reader_reason = data["reader_reason"]
    loans_reader = data["loans_reader"]
    loans_copy = data["loans_copy"]
    loans_time = data["loans_time"]
    loans_returned = data["loans_returned"]
    loans_status = data["loans_status"]
    history = data["history"]
    stats = data["stats"]

    table_stmt, index_stmt = common.schema_statements()
    conn = sqlite3.connect(str(out_path))
    try:
        conn.execute("PRAGMA journal_mode = MEMORY")
        conn.execute("PRAGMA synchronous = OFF")
        conn.execute("PRAGMA temp_store = MEMORY")
        conn.execute("PRAGMA cache_size = -131072")
        conn.execute("PRAGMA foreign_keys = ON")
        for stmt in table_stmt:
            conn.execute(stmt)

        conn.execute("BEGIN")

        conn.executemany(
            "INSERT INTO zone (zone_id, name) VALUES (?, ?)",
            [(z[0], z[1]) for z in ZONES],
        )
        conn.executemany(
            "INSERT INTO category (category_id, name, parent_id) VALUES (?, ?, NULL)",
            [(c[0], c[1]) for c in CATEGORIES],
        )

        def book_rows():
            for b in range(1, n_books + 1):
                c_id = CATEGORIES[book_cat[b]][0]
                yield (
                    f"B{b:06d}",
                    f"9787{b:09d}",
                    book_titles[b],
                    book_authors[b],
                    c_id,
                    int(book_years[b]),
                    _format_ts(day_strs, int(book_created_t[b])),
                )

        _insert_rows(
            conn,
            "INSERT INTO book (book_id, isbn, title, author, category_id, publish_year, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            book_rows(),
        )

        def copy_rows():
            for c in range(1, n_copies + 1):
                b = copy_book[c]
                yield (
                    f"K{c:06d}",
                    f"B{b:06d}",
                    f"310{c:010d}",
                    ZONES[book_zone_idx[b]][0],
                    CODE_TO_STATUS[copy_state[c]],
                    _format_ts(day_strs, int(copy_last_t[c] or copy_reg_t[c])),
                    _format_ts(day_strs, int(copy_reg_t[c])),
                )

        _insert_rows(
            conn,
            "INSERT INTO copy (copy_id, book_id, barcode, zone_id, status, status_updated_at, registered_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            copy_rows(),
        )

        def reader_rows():
            for r in range(1, n_readers + 1):
                yield (
                    f"R{r:05d}",
                    f"6200{r:08d}",
                    f"模拟读者{r:05d}",
                    reader_type[r],
                    int(reader_limit[r]),
                    int(reader_restricted[r]),
                    reader_reason[r],
                    _format_ts(day_strs, int(reader_t[r])),
                )

        _insert_rows(
            conn,
            "INSERT INTO reader (reader_id, card_no, display_name, reader_type, loan_limit, restricted,"
            " restricted_reason, registered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            reader_rows(),
        )

        status_names = ("active", "returned", "lost")

        def loan_rows():
            for li in range(len(loans_reader)):
                t = int(loans_time[li])
                d = t // DAY
                ret = int(loans_returned[li])
                yield (
                    f"L{li + 1:06d}",
                    f"R{int(loans_reader[li]):05d}",
                    f"K{int(loans_copy[li]):06d}",
                    f"B{int(copy_book[int(loans_copy[li])]):06d}",
                    _format_ts(day_strs, t),
                    day_strs[d + common.LOAN_PERIOD_DAYS],
                    _format_ts(day_strs, ret) if ret >= 0 else None,
                    status_names[loans_status[li]],
                )

        _insert_rows(
            conn,
            "INSERT INTO loan (loan_id, reader_id, copy_id, book_id, loan_at, due_date, returned_at, status)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            loan_rows(),
        )
        # reader_loan_span 由 DDL 触发器 trg_reader_loan_span 在 loan 插入时同步维护；
        # daily_loan_agg 按后端 _bump_daily_agg 同一口径从明细重建（与启动装载器一致）。
        common.populate_daily_loan_agg(conn)

        # 状态流水：按 (业务时间, 册件, 迁移) 排序后统一编号 H000001...
        history.sort(key=lambda item: (item[0], item[1], item[2], item[3], item[4]))

        def history_rows():
            for idx, (t, c, from_st, to_st, loan_no, cascade, reason_code) in enumerate(history, start=1):
                yield (
                    f"H{idx:06d}",
                    f"K{c:06d}",
                    CODE_TO_STATUS[from_st],
                    CODE_TO_STATUS[to_st],
                    _format_ts(day_strs, t),
                    f"L{loan_no:06d}" if loan_no else None,
                    CASCADE_CODE[cascade],
                    REASON_BY_CODE[reason_code],
                )

        _insert_rows(
            conn,
            "INSERT INTO copy_status_history (event_id, copy_id, from_status, to_status, business_at,"
            " cascaded_loan_id, cascaded_loan_status, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            history_rows(),
        )

        conn.execute("COMMIT")

        # 数据装完后再建索引（含部分唯一索引 uq_loan_active_per_copy）
        for stmt in index_stmt:
            conn.execute(stmt)
        # 与 backend.seed_trial 一致：收集优化器统计，保证正式规模走覆盖索引
        conn.execute("ANALYZE")

        # 规范化内容哈希（此时核心表与派生表均已完整；sqlite_stat1 不参与）
        hashes = common.normalized_content_hash(conn)
        counts = common.table_counts(conn)

        empty_info = _build_empty_filters(conn, snapshot_date, cutoff_at)

        meta_rows = {
            "datasetId": f"trial-formal-{seed}",
            "dataLabel": common.DATA_LABEL,
            "seed": str(seed),
            "generatorVersion": common.GENERATOR_VERSION,
            "snapshotDate": snapshot_date,
            "cutoffAt": cutoff_at,
            "asOf": cutoff_at,
            "timezone": common.TIMEZONE_NAME,
            "scale": "formal",
            "windowStart": common.WINDOW_START_ISO,
            "windowEndExclusive": end_excl_iso,
            "prng": "SplitMix64 (experiments/data/generate_trial.py)",
            "hashRule": common.HASH_RULE,
            "counts": json.dumps(
                {k: counts[k] for k in ("book", "copy", "reader", "loan", "copy_status_history")},
                sort_keys=True,
            ),
            "contentHash": hashes["contentHash"],
            "emptyFilters": json.dumps(empty_info["emptyFilters"], ensure_ascii=False, sort_keys=True),
            "zeroDenominatorFilter": json.dumps(
                empty_info["zeroDenominator"], ensure_ascii=False, sort_keys=True
            ),
            "simulationStats": json.dumps(stats, sort_keys=True),
        }
        conn.execute("BEGIN")
        conn.executemany(
            "INSERT INTO dataset_meta (key, value) VALUES (?, ?)", sorted(meta_rows.items())
        )
        conn.execute("COMMIT")

        fk_issues = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_issues:
            raise RuntimeError(f"生成后外键检查失败：{fk_issues[:5]}")
        quick = conn.execute("PRAGMA quick_check").fetchone()[0]
        if quick != "ok":
            raise RuntimeError(f"生成后 quick_check 失败：{quick}")
    finally:
        conn.close()

    duration = round(time.perf_counter() - started, 3)
    result = {
        "ok": True,
        "output": str(out_path.resolve()),
        "seed": seed,
        "snapshotDate": snapshot_date,
        "cutoffAt": cutoff_at,
        "asOf": cutoff_at,
        "timezone": common.TIMEZONE_NAME,
        "windowStart": common.WINDOW_START_ISO,
        "windowEndExclusive": end_excl_iso,
        "daysInWindow": last_day + 1,
        "generatorVersion": common.GENERATOR_VERSION,
        "dataLabel": common.DATA_LABEL,
        "counts": counts,
        "coreCounts": {
            k: counts[k] for k in ("book", "copy", "reader", "loan", "copy_status_history")
        },
        "derivedCounts": {
            k: counts[k] for k in common.DERIVED_TABLES
        },
        "contentHash": hashes["contentHash"],
        "tableHashes": hashes["tables"],
        "hashRule": common.HASH_RULE,
        "emptyFilters": empty_info["emptyFilters"],
        "zeroDenominator": empty_info["zeroDenominator"],
        "simulationStats": stats,
        "durationSeconds": duration,
        "environment": common.environment_info(),
    }
    return result


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="固定种子顺序事件模拟数据生成器（试运行正式规模 10000/50000/20000/300000）"
    )
    parser.add_argument("--seed", type=int, default=common.DEFAULT_SEED, help="随机种子（默认 20261228）")
    parser.add_argument(
        "--as-of",
        default=common.DEFAULT_CUTOFF_AT,
        help="绑定截止时刻 asOf / cutoffAt（带 +08:00，默认 2026-11-30T23:59:59+08:00）",
    )
    parser.add_argument("--output", required=True, help="输出 SQLite 数据库路径")
    parser.add_argument("--force", action="store_true", help="显式覆盖已存在的输出文件")
    parser.add_argument("--json-out", default=None, help="可选：将生成清单 JSON 写入该路径")
    args = parser.parse_args(argv)

    try:
        result = generate_database(args.output, seed=args.seed, as_of=args.as_of, force=args.force)
    except Exception as exc:  # noqa: BLE001 - CLI 以 JSON 报错并返回非零
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=True))
        return 1
    if args.json_out:
        common.json_dump_atomic(args.json_out, result)
    print(json.dumps(result, ensure_ascii=True, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
