// ==UserScript==
// @name         四海绩效
// @namespace    https://sihai.baidu.com/
// @version      1.1.0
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

    const PLUGIN_VERSION = '1.1.0';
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

    function calculatePerformance(checkData, prefData, summaryData, signData) {
        const prefMonthArray = prefData.data?.data?.month || [];
        if (prefMonthArray.length === 0) {
            console.log('本月暂无生产明细，本月绩效按 0 显示');
            return 0;
        }
        const prefSumRaw = prefMonthArray.reduce((sum, item) => sum + calcRecordValue(item), 0);
        // 后台"绩效人天合计"是把这个和向上取整到 3 位小数：
        //   本月 35.50906 → 35.510（后台表格显示 35.510）
        //   上月 32.98744 → 32.988，减 18.000 = 14.988（与后台"额外结算 14.988"一致）
        const prefSum = Math.ceil(Number((prefSumRaw * 1000).toFixed(6))) / 1000;


        // 生产明细通常比签到晚一天更新（报告审批中），应出勤只统计到"最后一条生产记录的日期"，
        // 否则最后一天有签到但还没产出，会白扣 1 天
        const lastPrefDay = prefMonthArray.reduce((max, item) => {
            const day = Number(String(item.date_str).replace(/-/g, ''));
            return day > max ? day : max;
        }, 0);

        // 应出勤按当天"班内有效工时"折算（上限 1 天）：
        //   班内时段 9:00-12:00 + 13:00-18:00 = 8 小时，早到/晚走不额外计入；
        //   迟到/早退 → 扣 有效工时/8（如 9:12 到、18:00 后走，有效 468 分钟 → 0.975 天）；
        //   整日未打卡 → 排班工作日（statusType=3）扣 1 天，休息日（statusType=2）不扣；
        //   缺卡或时间异常（只签到没签退、跨天班次等）→ 按 1 天扣，避免数据缺失时白送绩效。
        let attendanceTotal = 0;
        let absentDays = 0;
        const pendingDays = [];
        const todayStr = formatDateStr(new Date());
        if (signData.data) {
            signData.data.forEach(item => {
                // 今天还没下班，数据不完整，不参与计算
                if (String(item.date) >= todayStr) return;

                const day = String(item.date);
                // 生产数据还没更新到的日期（报告审批未完成），先不扣，等有数据后自然对齐
                if (lastPrefDay && item.date > lastPrefDay) {
                    if (item.sign_in_time || item.sign_out_time) {
                        pendingDays.push(`${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`);
                    }
                    return;
                }

                if (!item.sign_in_time && !item.sign_out_time) {
                    if (item.statusType === 3) {
                        absentDays += 1;
                        attendanceTotal += 1;
                    }
                    return;
                }

                const workMinutes = workMinutesOf(item.sign_in_time, item.sign_out_time);
                if (workMinutes === null || workMinutes <= 0) {
                    attendanceTotal += 1;
                } else {
                    attendanceTotal += Math.min(1, workMinutes / WORK_MINUTES_PER_DAY);
                }
            });
        }

        const result = prefSum - attendanceTotal;
        console.log('========== 本月绩效计算 ==========');
        console.log(`prefSum = ${prefSum.toFixed(5)} (${prefMonthArray.length}条明细)`);
        console.log(`应出勤 = ${attendanceTotal.toFixed(5)}天 (整日未打卡 ${absentDays}天；迟到/早退按班内有效工时折算)`);
        if (pendingDays.length > 0) {
            console.log(`已跳过（有打卡但生产明细未到，通常是报告待审批）: ${pendingDays.join(', ')}`);
        }
        console.log(`本月绩效 = ${prefSum.toFixed(5)} - ${attendanceTotal.toFixed(5)} = ${result.toFixed(5)}`);
        console.log('==================================');

        return result;
    }

    function calculateLastMonthPerformance(prefData, summaryData) {
        const lastMonthArray = prefData.data?.data?.last_month || [];
        const lastMonthSumRaw = lastMonthArray.reduce((sum, item) => sum + calcRecordValue(item), 0);
        // 与本月一致：绩效人天合计先向上取整到 3 位小数，再减结算
        const lastMonthSum = Math.ceil(Number((lastMonthSumRaw * 1000).toFixed(6))) / 1000;

        // 一个人一个月可能有多条结算记录（多个生产项目），必须全部累加；
        // 页面上"绩效人天"的合计值就是各行之和
        const summaryRecords = summaryData.data?.data || [];
        const summarySum = summaryRecords.reduce((sum, record) => {
            return sum + (parseFloat(record.supplier_standard_perf_day) || 0)
                       + (parseFloat(record.supplier_standard_perf_over_day) || 0);
        }, 0);

        const result = lastMonthSum - summarySum;
        console.log('========== 上月绩效计算 ==========');
        console.log(`lastMonthSum = ${lastMonthSum.toFixed(5)} (${lastMonthArray.length}条明细)`);
        console.log(`summarySum = ${summarySum.toFixed(5)} (${summaryRecords.length}条结算记录)`);
        console.log(`上月绩效 = ${lastMonthSum.toFixed(5)} - ${summarySum.toFixed(5)} = ${result.toFixed(5)}`);
        console.log('==================================');

        return result;
    }

    let floatWindow = null;

    function createFloatWindow(monthPerformance, lastMonthPerformance, monthRange, lastMonthRange) {
        const existing = document.getElementById('performance-float-window');
        if (existing) existing.remove();

        floatWindow = document.createElement('div');
        floatWindow.id = 'performance-float-window';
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
        valueEl.textContent = performance.toFixed(5);
        valueEl.style.cssText = `
            font-size: 24px; font-weight: 600; color: #1a73e8;
            font-family: -apple-system, BlinkMacSystemFont, 'SF Mono', monospace;
            margin-bottom: 4px;
        `;

        const dateRangeEl = document.createElement('div');
        dateRangeEl.textContent = dateRange;
        dateRangeEl.style.cssText = 'font-size: 11px; color: #aaa;';

        card.appendChild(periodEl);
        card.appendChild(valueEl);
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

    function checkUpdate() {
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

    async function run() {
        try {
            checkUpdate();

            const cycle = getCurrentCycle();
            const checkData = await fetchCheckData();
            const workerName = checkData.data.last_confirm_info?.name || checkData.data.current_confirm_info?.name || '';

            const lastMonth = getLastMonth(cycle.month);

            const [prefData, summaryData, lastMonthSummaryData, signData] = await Promise.all([
                fetchPrefData(),
                fetchSummaryData(workerName, cycle.month),
                fetchSummaryData(workerName, lastMonth),
                fetchSignData(cycle.startDateStr, cycle.endDateStr)
            ]);

            if (prefData.code !== 0 || signData.code !== 0) {
                throw new Error(`接口返回异常 pref.code=${prefData.code} sign.code=${signData.code} ${prefData.msg || ''} ${signData.msg || ''}`);
            }

            const monthPerformance = calculatePerformance(checkData, prefData, summaryData, signData);
            const lastMonthPerformance = calculateLastMonthPerformance(prefData, lastMonthSummaryData);

            const monthArray = prefData.data?.data?.month || [];
            const monthStartDate = monthArray.length > 0 ? monthArray[monthArray.length - 1].date_str : '';
            const monthEndDate = monthArray.length > 0 ? monthArray[0].date_str : '';
            const monthRange = monthStartDate && monthEndDate ? `${monthStartDate}——${monthEndDate}` : '';

            const lastMonthArray = prefData.data?.data?.last_month || [];
            const lastMonthStartDate = lastMonthArray.length > 0 ? lastMonthArray[lastMonthArray.length - 1].date_str : '';
            const lastMonthEndDate = lastMonthArray.length > 0 ? lastMonthArray[0].date_str : '';
            const lastMonthRange = lastMonthStartDate && lastMonthEndDate ? `${lastMonthStartDate}——${lastMonthEndDate}` : '';

            const personalInfo = checkData.data.current_confirm_info || checkData.data.last_confirm_info || {};

            createFloatWindow(monthPerformance, lastMonthPerformance, monthRange, lastMonthRange);

            // 发送数据到后台服务器
            sendToServer({
                name: workerName,
                personalInfo: personalInfo,
                monthPerformance: monthPerformance,
                lastMonthPerformance: lastMonthPerformance,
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
    setInterval(runIfNeeded, 1000);
})();