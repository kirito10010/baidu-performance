// ==UserScript==
// @name         四海绩效
// @namespace    https://sihai.baidu.com/
// @version      1.3.0
// @description  自动计算并显示本月和上月绩效
// @author       lijin
// @match        https://sihai.baidu.com/user-data-center*
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @connect      sihai.baidu.com
// @connect      172.16.0.168
// @connect      raw.githubusercontent.com
// @connect      github.com
// @updateURL    https://github.com/kirito10010/baidu-performance/raw/main/lijin-baidu-performance.user.js
// @downloadURL  https://github.com/kirito10010/baidu-performance/raw/main/lijin-baidu-performance.user.js
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    const PLUGIN_VERSION = '1.3.0';
    console.log(`[四海绩效] v${PLUGIN_VERSION} 已启动，地址: ${location.href}`);

    function getCurrentCycle() {
        const today = new Date();
        const year = today.getFullYear();
        const month = today.getMonth() + 1;
        const day = today.getDate();

        let cycleStart, cycleEnd, targetMonth;

        if (day >= 26) {
            cycleStart = new Date(year, month - 1, 26);
            if (month === 12) {
                cycleEnd = new Date(year + 1, 0, 25);
                targetMonth = `${year + 1}-01`;
            } else {
                cycleEnd = new Date(year, month, 25);
                targetMonth = `${year}-${String(month + 1).padStart(2, '0')}`;
            }
        } else {
            if (month === 1) {
                cycleStart = new Date(year - 1, 11, 26);
            } else {
                cycleStart = new Date(year, month - 2, 26);
            }
            cycleEnd = new Date(year, month - 1, 25);
            targetMonth = `${year}-${String(month).padStart(2, '0')}`;
        }

        return {
            startDate: cycleStart,
            endDate: cycleEnd,
            month: targetMonth,
            startDateStr: formatDateStr(cycleStart),
            endDateStr: formatDateStr(cycleEnd)
        };
    }

    function formatDateStr(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}${month}${day}`;
    }

    // 单条记录的绩效人天（全精度，不做截断）：
    //   定额工序（eff > 0，如 eff=1800 表示 1800 量/人天）→ 实际工作量 / 额定效率
    //   无定额工序（eff = 0）→ 实际用时 / 8
    // 先全精度累加，最后统一保留 5 位小数（四舍五入）后再显示/上报
    function calcRecordValue(item) {
        const eff = parseFloat(item.eff) || 0;
        const durations = parseFloat(item.durations) || 0;
        const times = parseFloat(item.times) || 0;
        return eff > 0 ? times / eff : durations / 8;
    }

    // 班内时间：上午 9:00-12:00、下午 13:00-18:00，合计 8 小时。
    // 只有落在班内时段的时间算有效工时，早到晚走都不额外计入
    const WORK_SEGMENTS = [[9 * 60, 12 * 60], [13 * 60, 18 * 60]];
    const WORK_MINUTES_PER_DAY = 8 * 60;

    function toMinutes(dateTimeStr) {
        if (!dateTimeStr) return null;
        const clock = String(dateTimeStr).trim().split(' ')[1];
        if (!clock) return null;
        // 平台按分钟计（不记秒）：09:12:16 按 09:12 算
        const [h, m] = clock.split(':').map(Number);
        return h * 60 + m;
    }

    // 计算签到~签退落在班内时段内的有效分钟数；缺卡或时间异常返回 null
    function workMinutesOf(signIn, signOut) {
        const start = toMinutes(signIn);
        const end = toMinutes(signOut);
        if (start === null || end === null || end <= start) return null;
        let total = 0;
        WORK_SEGMENTS.forEach(segment => {
            const s = Math.max(start, segment[0]);
            const e = Math.min(end, segment[1]);
            if (e > s) total += e - s;
        });
        return total;
    }

    // 20261112 → 2026-11-12
    function toDashDate(dateNum) {
        const s = String(dateNum);
        return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
    }

    function todayDash() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    // 统一日期格式：2026-10-26 / 2026年10月26日 / 2026/10/26 / 20261026 / 全角数字 → 2026-10-26
    function normalizeDate(value) {
        if (!value) return '';
        // 全角数字转半角
        const text = String(value).trim().replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
        const matched = text.match(/(\d{4})\D*(\d{1,2})\D*(\d{1,2})/);
        if (!matched) return text;
        return `${matched[1]}-${String(matched[2]).padStart(2, '0')}-${String(matched[3]).padStart(2, '0')}`;
    }

    // 日期区间统一成 "2026-10-26——2026-11-19"（兼容缓存里存的旧格式）
    function formatDateRange(rangeText) {
        if (!rangeText) return '';
        return String(rangeText).split('——').map(part => normalizeDate(part)).join('——');
    }

    // 平台口径：向上取整到 3 位小数
    function ceil3(value) {
        return Math.ceil(Number((value * 1000).toFixed(6))) / 1000;
    }

    function toNum(value) {
        const n = parseFloat(value);
        return isNaN(n) ? 0 : n;
    }

    // 排班表：{ "2026-11-02": "班", "2026-11-07": "休" }
    // 排班接口不可用时，退回按打卡记录推断（有打卡或整日未打卡即视为班日）
    function buildWorkdayMap(scheduleData, signData) {
        const map = {};
        const rows = scheduleData?.data;
        if (Array.isArray(rows)) {
            rows.forEach(row => {
                Object.keys(row).forEach(key => {
                    if (/^\d{4}-\d{2}-\d{2}$/.test(key)) map[key] = row[key];
                });
            });
        }
        if (signData?.data) {
            signData.data.forEach(item => {
                const day = toDashDate(item.date);
                if (map[day] === undefined) {
                    map[day] = (item.sign_in_time || item.sign_out_time || item.statusType === 3) ? '班' : '休';
                }
            });
        }
        return map;
    }

    // 按结算行的"额定天数"把日期切成若干段
    // 额定天数 = 该考勤项目期间的排班班日数，换项目一般发生在两个班日之间
    function splitDatesByQuota(axis, workdayMap, settlementRows) {
        if (settlementRows.length <= 1) return [axis];
        const groups = [];
        let idx = 0;
        settlementRows.forEach((row, i) => {
            const start = idx;
            if (i === settlementRows.length - 1) {
                groups.push(axis.slice(start));
                idx = axis.length;
                return;
            }
            const quota = Math.round(toNum(row.supplier_standard_perf_day));
            let workdays = 0;
            while (idx < axis.length && workdays < quota) {
                if (workdayMap[axis[idx]] !== '休') workdays += 1;
                idx += 1;
            }
            // 把紧跟的休息日并入前一段（换项目发生在休息日之后）
            while (idx < axis.length && workdayMap[axis[idx]] === '休') idx += 1;
            groups.push(axis.slice(start, idx));
        });
        return groups;
    }

    function fetchCheckData() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: 'https://sihai.baidu.com/supplier-api/api/out/workerV2/worker-confirm/check',
                onload: function(response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        resolve(data);
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: reject
            });
        });
    }

    function fetchPrefData() {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: 'https://sihai.baidu.com/supplier-api/api/out/worker/report/pref',
                onload: function(response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        resolve(data);
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: reject
            });
        });
    }

    function fetchSummaryData(workerName, month) {
        const encodedName = encodeURIComponent(workerName);
        const url = `https://sihai.baidu.com/supplier-api/api/out/perf/worker-stat/summary?month=${month}&worker_name=${encodedName}&new=1`;
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                onload: function(response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        resolve(data);
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: reject
            });
        });
    }

    function fetchSignData(startDate, endDate) {
        const url = `https://sihai.baidu.com/supplier-api/api/out/worker/report/sign?start_date=${startDate}&end_date=${endDate}`;
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                onload: function(response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        resolve(data);
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: reject
            });
        });
    }

    // 排班：每天 班/休，另带 needSign（应打卡天数）/ sign（已打卡天数）
    function fetchScheduleData(startDate, endDate) {
        const url = `https://sihai.baidu.com/supplier-api/api/out/worker/report/schedule?start_date=${startDate}&end_date=${endDate}`;
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                onload: function(response) {
                    try {
                        const data = JSON.parse(response.responseText);
                        resolve(data);
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: reject
            });
        });
    }


    // 结算数据拿不到时的兜底：按打卡记录折算应出勤天数
    function attendanceBasedDeduction(signData, todayDate, lastPrefDate) {
        let deduction = 0;
        let absentDays = 0;
        const pending = [];
        if (signData?.data) {
            signData.data.forEach(item => {
                const day = toDashDate(item.date);
                if (day >= todayDate) return;                 // 今天还没下班，不参与
                if (day > lastPrefDate) {                     // 生产明细还没审批下来的日子先不扣
                    if (item.sign_in_time || item.sign_out_time) pending.push(day);
                    return;
                }
                if (!item.sign_in_time && !item.sign_out_time) {
                    if (item.statusType === 3) {                // 排班工作日整日未打卡
                        absentDays += 1;
                        deduction += 1;
                    }
                    return;
                }
                const workMinutes = workMinutesOf(item.sign_in_time, item.sign_out_time);
                deduction += (workMinutes === null || workMinutes <= 0)
                    ? 1
                    : Math.min(1, workMinutes / WORK_MINUTES_PER_DAY);
            });
        }
        return { deduction, absentDays, pending };
    }

    function calculatePerformance(checkData, prefData, summaryData, signData, scheduleData) {
        const prefMonthArray = prefData.data?.data?.month || [];
        if (prefMonthArray.length === 0) {
            console.log('本月暂无生产明细，本月绩效按 0 显示');
            return { total: 0, rows: [] };
        }

        // 每日绩效人天（全精度，最后统一保留 5 位）
        const dayValue = {};
        prefMonthArray.forEach(item => {
            const day = normalizeDate(item.date_str);
            dayValue[day] = (dayValue[day] || 0) + calcRecordValue(item);
        });
        const prefDates = Object.keys(dayValue).sort();
        const lastPrefDate = prefDates[prefDates.length - 1];
        const todayDate = todayDash();
        const workdayMap = buildWorkdayMap(scheduleData, signData);

        // 结算行（考勤项目）：月中换过项目的人会有多行，每行单独结算
        const settlementRows = summaryData.data?.data || [];

        if (settlementRows.length === 0) {
            const peopleDays = ceil3(prefDates.reduce((sum, day) => sum + dayValue[day], 0));
            const attendance = attendanceBasedDeduction(signData, todayDate, lastPrefDate);
            const value = peopleDays - attendance.deduction;
            console.log('========== 本月绩效计算（无结算数据，按打卡估算） ==========');
            console.log(`人天合计 = ${peopleDays.toFixed(3)} (${prefMonthArray.length}条明细)`);
            console.log(`应出勤 = ${attendance.deduction.toFixed(5)}天 (整日未打卡 ${attendance.absentDays}天)`);
            console.log(`本月绩效 = ${peopleDays.toFixed(3)} - ${attendance.deduction.toFixed(5)} = ${value.toFixed(5)}`);
            console.log('==================================');
            return { total: value, rows: [{ project: '', peopleDays, deduction: attendance.deduction, value }] };
        }

        // 日期轴：排班 / 打卡 / 生产日期取并集（只到今天就止）
        const axisSet = new Set(Object.keys(workdayMap));
        prefDates.forEach(day => axisSet.add(day));
        if (signData?.data) signData.data.forEach(item => axisSet.add(toDashDate(item.date)));
        const axis = Array.from(axisSet).filter(day => day <= todayDate).sort();

        const groups = splitDatesByQuota(axis, workdayMap, settlementRows);
        const rows = settlementRows.map((row, index) => {
            const period = groups[index] || [];
            // 该结算行的人天合计（向上取整到 3 位，与后台一致）
            const peopleDays = ceil3(period.reduce((sum, day) => sum + (dayValue[day] || 0), 0));
            // 该行的应出勤 = 额定 + 加班 + 法定节假日 + 节假日调休
            const standard = toNum(row.supplier_standard_perf_day)
                + toNum(row.supplier_standard_perf_over_day)
                + toNum(row.supplier_holiday_over_day)
                + toNum(row.supplier_change_holiday_over_day);
            // 生产明细还没审批下来的班日（晚于最后一条生产记录、且早于今天）先不扣
            const pending = period.filter(day => day > lastPrefDate && day < todayDate && workdayMap[day] !== '休').length;
            const deduction = standard - pending;
            return {
                project: row.project_name || '',
                peopleDays: peopleDays,
                deduction: deduction,
                pending: pending,
                value: peopleDays - deduction
            };
        });

        const total = rows.reduce((sum, row) => sum + row.value, 0);
        console.log('========== 本月绩效计算 ==========');
        rows.forEach(row => {
            console.log(`[${row.project || '合计'}] 人天 ${row.peopleDays.toFixed(3)} - 应出勤 ${row.deduction.toFixed(5)}${row.pending > 0 ? `（含待审批跳过 ${row.pending} 天）` : ''} = ${row.value.toFixed(5)}`);
        });
        if (rows.length > 1) console.log(`本月绩效合计 = ${total.toFixed(5)}`);
        console.log('==================================');

        return { total: total, rows: rows };
    }

    function calculateLastMonthPerformance(prefData, summaryData) {
        const summaryRecords = summaryData.data?.data || [];

        // 月末结算后后台会给出"额外结算人天"，直接累加就是最终值
        const extras = summaryRecords.map(record => parseFloat(record.suppiler_ext_worker_day));
        if (summaryRecords.length > 0 && extras.every(value => !isNaN(value))) {
            const rows = summaryRecords.map((record, index) => ({
                project: record.project_name || '',
                value: extras[index]
            }));
            const total = rows.reduce((sum, row) => sum + row.value, 0);
            console.log('========== 上月绩效计算（取后台额外结算） ==========');
            rows.forEach(row => console.log(`[${row.project || '合计'}] ${row.value.toFixed(5)}`));
            if (rows.length > 1) console.log(`上月绩效合计 = ${total.toFixed(5)}`);
            console.log('==================================');
            return { total: total, rows: rows };
        }

        // 结算未出数时：人天合计（向上取整 3 位）− 结算天数
        const lastMonthArray = prefData.data?.data?.last_month || [];
        const lastMonthSum = ceil3(lastMonthArray.reduce((sum, item) => sum + calcRecordValue(item), 0));
        const summarySum = summaryRecords.reduce((sum, record) => {
            return sum + toNum(record.supplier_standard_perf_day)
                       + toNum(record.supplier_standard_perf_over_day);
        }, 0);
        const result = lastMonthSum - summarySum;
        console.log('========== 上月绩效计算 ==========');
        console.log(`lastMonthSum = ${lastMonthSum.toFixed(3)} (${lastMonthArray.length}条明细)`);
        console.log(`summarySum = ${summarySum.toFixed(5)} (${summaryRecords.length}条结算记录)`);
        console.log(`上月绩效 = ${lastMonthSum.toFixed(3)} - ${summarySum.toFixed(5)} = ${result.toFixed(5)}`);
        console.log('==================================');

        return { total: result, rows: [{ project: '', value: result }] };
    }

    let floatWindow = null;

    function createFloatWindow(monthPerformance, lastMonthPerformance, monthRange, lastMonthRange) {
        const existing = document.getElementById('performance-float-window');
        if (existing) existing.remove();

        floatWindow = document.createElement('div');
        floatWindow.id = 'performance-float-window';
        // 禁止浏览器翻译改写浮窗文字（否则日期会被翻成"2026年10月26日"）
        floatWindow.setAttribute('translate', 'no');
        floatWindow.classList.add('notranslate');
        floatWindow.style.cssText = `
            position: fixed; right: 20px; bottom: 20px; width: 290px;
            background: #ffffff; border-radius: 16px;
            box-shadow: 0 4px 24px rgba(0,0,0,0.08);
            padding: 16px; z-index: 9999; cursor: move; user-select: none;
        `;

        const header = document.createElement('div');
        header.style.cssText = `
            display: flex; justify-content: space-between; align-items: center;
            margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid #f0f0f0;
        `;

        const title = document.createElement('div');
        title.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>';
        title.style.cssText = 'margin-right: 8px; color: #1a73e8;';

        const titleText = document.createElement('span');
        titleText.textContent = '绩效统计';
        titleText.style.cssText = 'font-size: 15px; font-weight: 600; color: #333;';

        const headerLeft = document.createElement('div');
        headerLeft.style.display = 'flex';
        headerLeft.style.alignItems = 'center';
        headerLeft.appendChild(title);
        headerLeft.appendChild(titleText);

        const closeBtn = document.createElement('button');
        closeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
        closeBtn.style.cssText = `
            width: 26px; height: 26px; border: none; background: transparent;
            border-radius: 50%; cursor: pointer; display: flex;
            align-items: center; justify-content: center;
            color: #999; transition: all 0.2s;
        `;
        closeBtn.onclick = (e) => { e.stopPropagation(); floatWindow.remove(); };
        closeBtn.onmouseenter = () => { closeBtn.style.background = '#f5f5f5'; closeBtn.style.color = '#666'; };
        closeBtn.onmouseleave = () => { closeBtn.style.background = 'transparent'; closeBtn.style.color = '#999'; };

        header.appendChild(headerLeft);
        header.appendChild(closeBtn);

        const monthCard = createPerformanceCard('本月', monthPerformance, monthRange);
        const lastMonthCard = createPerformanceCard('上月', lastMonthPerformance, lastMonthRange);

        const cardContainer = document.createElement('div');
        cardContainer.style.display = 'flex';
        cardContainer.style.flexDirection = 'column';
        cardContainer.style.gap = '12px';
        cardContainer.appendChild(monthCard);
        cardContainer.appendChild(lastMonthCard);

        floatWindow.appendChild(header);
        floatWindow.appendChild(cardContainer);

        let isDragging = false, startX, startY, startLeft, startTop;
        floatWindow.addEventListener('mousedown', (e) => {
            if (e.target.closest('button')) return;
            isDragging = true;
            startX = e.clientX; startY = e.clientY;
            const rect = floatWindow.getBoundingClientRect();
            startLeft = rect.left; startTop = rect.top;
            floatWindow.style.transform = 'scale(1.02)';
            floatWindow.style.boxShadow = '0 8px 32px rgba(0,0,0,0.12)';
        });
        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;
            const newLeft = Math.max(0, Math.min(window.innerWidth - floatWindow.offsetWidth, startLeft + e.clientX - startX));
            const newTop = Math.max(0, Math.min(window.innerHeight - floatWindow.offsetHeight, startTop + e.clientY - startY));
            floatWindow.style.left = newLeft + 'px';
            floatWindow.style.top = newTop + 'px';
            floatWindow.style.right = 'auto';
            floatWindow.style.bottom = 'auto';
        });
        document.addEventListener('mouseup', () => {
            isDragging = false;
            floatWindow.style.transform = 'scale(1)';
            floatWindow.style.boxShadow = '0 4px 24px rgba(0,0,0,0.08)';
        });

        document.body.appendChild(floatWindow);
    }

    function createPerformanceCard(period, performance, dateRange) {
        const card = document.createElement('div');
        card.style.cssText = `
            background: linear-gradient(135deg, #fafafa 0%, #f5f5f5 100%);
            border-radius: 12px; padding: 14px;
        `;

        const periodEl = document.createElement('div');
        periodEl.textContent = period;
        periodEl.style.cssText = 'font-size: 12px; color: #888; margin-bottom: 6px;';

        const valueEl = document.createElement('div');
        valueEl.textContent = performance.total.toFixed(5);
        valueEl.style.cssText = `
            font-size: 24px; font-weight: 600; color: #1a73e8;
            font-family: -apple-system, BlinkMacSystemFont, 'SF Mono', monospace;
            margin-bottom: 4px;
        `;

        const dateRangeEl = document.createElement('div');
        dateRangeEl.textContent = formatDateRange(dateRange);
        dateRangeEl.style.cssText = 'font-size: 11px; color: #aaa;';

        card.appendChild(periodEl);
        card.appendChild(valueEl);

        // 月中换过项目：按考勤项目分行显示各自的结算值
        if (performance.rows && performance.rows.length > 1) {
            performance.rows.forEach(row => {
                const rowEl = document.createElement('div');
                rowEl.textContent = `${row.project || '项目'}：${row.value.toFixed(5)}`;
                rowEl.style.cssText = 'font-size: 11px; color: #666; margin-bottom: 2px;';
                card.appendChild(rowEl);
            });
        }

        card.appendChild(dateRangeEl);

        return card;
    }

    function getLastMonth(currentMonth) {
        const [year, month] = currentMonth.split('-').map(Number);
        let lastYear = year;
        let lastMonthNum = month - 1;
        if (lastMonthNum === 0) {
            lastYear = year - 1;
            lastMonthNum = 12;
        }
        return `${lastYear}-${String(lastMonthNum).padStart(2, '0')}`;
    }

    async function sendToServer(data) {
        const SERVER_URL = 'http://172.16.0.168:8080';
        
        const sendData = {
            name: data.name,
            worker_id: data.personalInfo.worker_id || '',
            id_card: data.personalInfo.id_card || '',
            mobile: data.personalInfo.mobile || '',
            email: data.personalInfo.email || '',
            baidu_hi: data.personalInfo.baidu_hi || '',
            sex_text: data.personalInfo.sex_text || '',
            company_text: data.personalInfo.company_text || '',
            project_text: data.personalInfo.project_text || '',
            site_text: data.personalInfo.site_text || '',
            work_type_text: data.personalInfo.work_type_text || '',
            employment_type_text: data.personalInfo.employment_type_text || '',
            on_site_text: data.personalInfo.on_site_text || '',
            status_text: data.personalInfo.status_text || '',
            onboard_time: data.personalInfo.onboard_time || '',
            resign_time: data.personalInfo.resign_time || '',
            sign_types_text: data.personalInfo.sign_types_text ? Object.values(data.personalInfo.sign_types_text).join(', ') : '',
            month_performance: data.monthPerformance.toFixed(5),
            month_date_range: data.monthRange,
            last_month_performance: data.lastMonthPerformance.toFixed(5),
            last_month_date_range: data.lastMonthRange,
            upload_time: new Date().toLocaleString('zh-CN')
        };

        GM_xmlhttpRequest({
            method: 'POST',
            url: SERVER_URL,
            headers: {
                'Content-Type': 'application/json'
            },
            data: JSON.stringify(sendData),
            onload: (res) => {
                try {
                    const response = JSON.parse(res.responseText);
                    if (response.code === 0) {
                        console.log('✓ 数据发送成功');
                    } else {
                        console.log('✗ 服务器返回错误:', response.msg);
                    }
                } catch {
                    console.log('✓ 数据发送成功');
                }
            },
            onerror: (err) => {
                console.error('✗ 数据发送失败:', err);
            }
        });
    }

    const UPDATE_URL = 'https://github.com/kirito10010/baidu-performance/raw/main/lijin-baidu-performance.user.js';
    const RAW_VERSION_URL = 'https://raw.githubusercontent.com/kirito10010/baidu-performance/main/lijin-baidu-performance.user.js';
    const CURRENT_VERSION = PLUGIN_VERSION;
    // 更新检查要下载整个脚本（几十 KB），每次打开页面都查一遍没必要，4 小时内只查一次
    const UPDATE_CHECK_INTERVAL = 4 * 60 * 60 * 1000;

    function checkUpdate() {
        try {
            const lastChecked = Number(localStorage.getItem('sx_perf_update_checked') || 0);
            if (lastChecked && Date.now() - lastChecked < UPDATE_CHECK_INTERVAL) return;
            localStorage.setItem('sx_perf_update_checked', String(Date.now()));
        } catch (e) {
            // localStorage 不可用时每次都查
        }
        GM_xmlhttpRequest({
            method: 'GET',
            url: RAW_VERSION_URL,
            onload: function(response) {
                try {
                    const match = response.responseText.match(/@version\s+([\d.]+)/);
                    if (match) {
                        const latestVersion = match[1];
                        if (compareVersions(latestVersion, CURRENT_VERSION) > 0) {
                            if (confirm(`检测到新版本 v${latestVersion}\n当前版本 v${CURRENT_VERSION}\n\n是否立即更新？`)) {
                                window.open(UPDATE_URL, '_blank');
                            }
                        } else {
                            console.log('✓ 插件已是最新版本 v' + CURRENT_VERSION);
                        }
                    }
                } catch (e) {
                    console.log('✗ 检查更新失败:', e);
                }
            },
            onerror: function() {
                console.log('✗ 检查更新失败');
            }
        });
    }

    function compareVersions(v1, v2) {
        const parts1 = v1.split('.').map(Number);
        const parts2 = v2.split('.').map(Number);
        for (let i = 0; i < Math.max(parts1.length, parts2.length); i++) {
            const p1 = parts1[i] || 0;
            const p2 = parts2[i] || 0;
            if (p1 > p2) return 1;
            if (p1 < p2) return -1;
        }
        return 0;
    }

    // 结果缓存：短时间内重复进页面直接秒开，后台再刷新
    const RESULT_CACHE_KEY = 'sx_perf_result_v2';
    const RESULT_CACHE_TTL = 10 * 60 * 1000;

    function readResultCache() {
        try {
            const raw = localStorage.getItem(RESULT_CACHE_KEY);
            if (!raw) return null;
            const cache = JSON.parse(raw);
            if (!cache || !cache.savedAt || !cache.month || !cache.lastMonth) return null;
            if (Date.now() - cache.savedAt > RESULT_CACHE_TTL) return null;
            return cache;
        } catch (e) {
            return null;
        }
    }

    function writeResultCache(result) {
        try {
            localStorage.setItem(RESULT_CACHE_KEY, JSON.stringify(Object.assign({}, result, { savedAt: Date.now() })));
        } catch (e) {
            // localStorage 不可用时忽略
        }
    }

    // 给每个请求打上耗时日志，方便定位慢在哪一步
    async function timed(label, promise) {
        const start = Date.now();
        try {
            const result = await promise;
            console.log(`[四海绩效] ${label} 用时 ${Date.now() - start}ms`);
            return result;
        } catch (error) {
            console.log(`[四海绩效] ${label} 失败 用时 ${Date.now() - start}ms`, error);
            throw error;
        }
    }

    async function run() {
        const runStart = Date.now();

        // 有缓存就先画出来，不用等网络
        const cached = readResultCache();
        if (cached) {
            createFloatWindow(cached.month, cached.lastMonth, cached.monthRange, cached.lastMonthRange);
            console.log(`[四海绩效] 已用缓存秒开（${Math.round((Date.now() - cached.savedAt) / 1000)} 秒前的数据），后台刷新中`);
        }

        try {
            // 更新检查不阻塞主流程
            checkUpdate();

            const cycle = getCurrentCycle();
            // 第一批并发：个人信息 + 生产明细 + 打卡（check 不再挡在前面）
            const [checkData, prefData, signData] = await Promise.all([
                timed('check', fetchCheckData()),
                timed('pref', fetchPrefData()),
                timed('sign', fetchSignData(cycle.startDateStr, cycle.endDateStr))
            ]);

            if (prefData.code !== 0 || signData.code !== 0) {
                throw new Error(`接口返回异常 pref.code=${prefData.code} sign.code=${signData.code} ${prefData.msg || ''} ${signData.msg || ''}`);
            }

            const workerName = checkData.data?.last_confirm_info?.name || checkData.data?.current_confirm_info?.name || '';
            const lastMonth = getLastMonth(cycle.month);

            // 第二批并发：结算数据依赖名字
            const [summaryData, lastMonthSummaryData] = await Promise.all([
                timed('summary', fetchSummaryData(workerName, cycle.month)),
                timed('summary-last', fetchSummaryData(workerName, lastMonth))
            ]);

            // 只有月中换过项目（结算多行）才需要排班表切分日期，单行用户少发一个请求
            const settlementRows = summaryData.data?.data || [];
            const scheduleData = settlementRows.length > 1
                ? await timed('schedule', fetchScheduleData(cycle.startDateStr, cycle.endDateStr))
                : null;

            const monthPerformance = calculatePerformance(checkData, prefData, summaryData, signData, scheduleData);
            const lastMonthPerformance = calculateLastMonthPerformance(prefData, lastMonthSummaryData);

            const monthArray = prefData.data?.data?.month || [];
            const monthStartDate = monthArray.length > 0 ? normalizeDate(monthArray[monthArray.length - 1].date_str) : '';
            const monthEndDate = monthArray.length > 0 ? normalizeDate(monthArray[0].date_str) : '';
            const monthRange = monthStartDate && monthEndDate ? `${monthStartDate}——${monthEndDate}` : '';

            const lastMonthArray = prefData.data?.data?.last_month || [];
            const lastMonthStartDate = lastMonthArray.length > 0 ? normalizeDate(lastMonthArray[lastMonthArray.length - 1].date_str) : '';
            const lastMonthEndDate = lastMonthArray.length > 0 ? normalizeDate(lastMonthArray[0].date_str) : '';
            const lastMonthRange = lastMonthStartDate && lastMonthEndDate ? `${lastMonthStartDate}——${lastMonthEndDate}` : '';

            // 数值或日期区间有变化才重画，避免浮窗闪一下、位置被重置
            const changed = !cached
                || cached.month.total !== monthPerformance.total
                || cached.lastMonth.total !== lastMonthPerformance.total
                || JSON.stringify(cached.month.rows) !== JSON.stringify(monthPerformance.rows)
                || cached.monthRange !== monthRange
                || cached.lastMonthRange !== lastMonthRange;

            if (changed) {
                createFloatWindow(monthPerformance, lastMonthPerformance, monthRange, lastMonthRange);
                console.log(`[四海绩效] 浮窗更新完成，总用时 ${Date.now() - runStart}ms`);
            } else {
                console.log(`[四海绩效] 数据无变化，沿用缓存渲染，总用时 ${Date.now() - runStart}ms`);
            }

            writeResultCache({
                month: monthPerformance,
                lastMonth: lastMonthPerformance,
                monthRange: monthRange,
                lastMonthRange: lastMonthRange
            });

            const personalInfo = checkData.data?.current_confirm_info || checkData.data?.last_confirm_info || {};

            // 发送数据到后台服务器（不阻塞显示）
            sendToServer({
                name: workerName,
                personalInfo: personalInfo,
                monthPerformance: monthPerformance.total,
                lastMonthPerformance: lastMonthPerformance.total,
                monthRange: monthRange,
                lastMonthRange: lastMonthRange
            });
        } catch (error) {
            console.error('[四海绩效] 计算失败:', error);
            // 出错时给出可见提示，避免"页面什么都不出现"却查不到原因
            try {
                GM_notification({
                    title: `四海绩效 v${PLUGIN_VERSION} 计算失败`,
                    text: String((error && error.message) || error),
                    timeout: 8000
                });
            } catch (e) {
                // GM_notification 不可用时忽略
            }
        }
    }

    // 页面是 Vue 单页应用，站内跳转不会重新加载脚本，这里监听地址变化后补跑一次
    let lastRunUrl = '';

    function runIfNeeded() {
        if (location.pathname.indexOf('/user-data-center') !== 0) return;
        if (location.href === lastRunUrl) return;
        lastRunUrl = location.href;
        run();
    }

    runIfNeeded();
    window.addEventListener('popstate', runIfNeeded);
    window.addEventListener('hashchange', runIfNeeded);
    // 站内路由切换后补跑；400ms 一次足够，比 1s 少等一会儿
    setInterval(runIfNeeded, 400);
})();