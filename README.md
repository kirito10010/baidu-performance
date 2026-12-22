# 百度绩效计算插件

篡改猴（Tampermonkey）用户脚本，自动获取四海数据并计算本月和上月绩效。

## 功能

- 自动获取个人信息、生产明细、签到记录、结算数据
- 本月绩效按后台结算口径计算：绩效人天合计 − 应出勤
- 支持月中换项目（多条结算记录），按额定天数切分日期区间，必要时获取排班表
- 上月绩效：后台已给出“额外结算”时直接取额外结算，否则按“人天合计 − 结算天数”计算
- 浮窗显示本月/上月绩效及统计日期范围，可拖动
- 结果缓存 10 分钟，打开页面先显示缓存再后台刷新
- 自动检查更新
- 可选：将绩效结果上报到局域网服务器

## 绩效计算公式

单条生产记录的绩效人天：

- `eff > 0`（定额工序）：`times / eff`
- `eff === 0`（非定额工序）：`durations / 8`

本月绩效：

- 按日汇总生产明细，向上取整到 3 位小数，得到“绩效人天合计”
- 应出勤 = `supplier_standard_perf_day + supplier_standard_perf_over_day + supplier_holiday_over_day + supplier_change_holiday_over_day`
- 扣除生产明细尚未审批的班日（最后一条生产记录之后、今天之前）
- `本月绩效 = 绩效人天合计 − 应出勤`

上月绩效：

- 若后台已给出 `suppiler_ext_worker_day`（额外结算），直接累加各项目额外结算
- 否则 `上月绩效 = 上月人天合计 − (supplier_standard_perf_day + supplier_standard_perf_over_day)`

## 文件结构

- `lijin-baidu-performance.user.js` — 篡改猴用户脚本
- `server.py` — 局域网绩效数据接收服务（监听 `172.16.0.168:8080`，数据保存到 `performance_data/`）
- `启动服务器.vbs` — Windows 下后台启动 `server.py`
- `返回结构/` — 四海接口返回示例（本地参考，已 gitignore）
- `performance_data/` — 上报数据保存目录（已 gitignore）

## 安装

1. 安装 [Tampermonkey](https://www.tampermonkey.net/) 浏览器插件
2. 点击 [lijin-baidu-performance.user.js](https://github.com/kirito10010/baidu-performance/raw/main/lijin-baidu-performance.user.js) 安装

## 本地服务器

双击 `启动服务器.vbs` 后台启动服务器，监听 `172.16.0.168:8080`。

数据保存在 `performance_data/` 目录。

## 更新日志

### v1.3.0

- 本月绩效改为使用后台结算数据（额定结算 + 加班结算 + 法定节假日 + 节假日调休）计算，与后台结果保持一致
- 支持月中更换考勤项目：按额定天数切分日期区间，多结算行时自动获取排班表
- 新增结果缓存（10 分钟），打开页面先用缓存渲染并后台刷新
- 新增接口耗时日志、计算失败通知
- 兼容多种日期格式，修复浏览器翻译导致日期/浮窗文字异常

### v1.1.0

- 应出勤改为按打卡班内有效工时折算，支持迟到、早退、半天及整日未打卡
- 跳过生产明细尚未审批的日期，避免多扣
- 浮窗增加上月绩效和统计日期范围显示

### v1.0.3

- 适配当天只上 5 小时、3 小时、2 小时、1 小时等上半天的情况

### v1.0.2

- 本月绩效改为按签到记录折算应出勤天数

### v1.0.1

- 绩效结果保留 5 位小数

### v1.0.0

- 初始版本：自动计算并显示本月绩效
