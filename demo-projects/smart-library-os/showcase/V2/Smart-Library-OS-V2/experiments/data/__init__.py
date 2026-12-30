"""试运行数据实验包（trial-data-experiments）。

模块：
- ``generate_trial``   固定种子顺序事件生成器（正式规模 10000/50000/20000/300000）
- ``check_invariants`` 引用、业务顺序、额度、状态流水回放、分组守恒与同库对账
- ``compare_candidates`` 隔离夹具上的候选规则对照（时间边界 / 逾期定义 / 五态库存 / 遗失联动）
- ``run_experiments``  运行全部实验并写出 reports/trial/data-experiments.json
"""
