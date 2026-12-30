import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const source = await readFile(new URL("../work/dates.js",import.meta.url),"utf8");
const {factoryDate,addDays,isOverdue,planRange,planRangeDays,planRangesOverlap,workPlanRange,defaultWorkPlanRange,isWorkPlanOverdue,usDate,usDateTime,usMonth,BUSINESS_START_DATE,BUSINESS_START_MONTH,BUSINESS_START_YEAR,requireBusinessDate,businessDateRange,businessMonthRange} = await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
assert.equal(factoryDate("America/New_York",new Date("2026-12-16T04:59:59Z")),"2026-12-15");
assert.equal(factoryDate("America/New_York",new Date("2026-12-16T05:00:00Z")),"2026-12-16");
assert.equal(factoryDate("America/New_York",new Date("2026-03-08T04:59:59Z")),"2026-03-07");
assert.equal(factoryDate("America/New_York",new Date("2026-03-09T04:00:00Z")),"2026-03-09");
assert.equal(isOverdue("2026-12-13","2026-12-15",3),false);
assert.equal(isOverdue("2026-12-12","2026-12-15",3),true);
assert.equal(isOverdue("2020-01-01","2026-12-15",null),false);
assert.equal(addDays("2026-03-08",-1),"2026-03-07");
console.log("Calendar regression passed");


assert.deepEqual(planRange("2026-12-18","2026-12-20"),{start:"2026-12-18",end:"2026-12-20"});
assert.equal(planRangeDays({start:"2026-12-18",end:"2026-12-20"}),3);
assert.equal(planRangeDays({start:"2026-12-31",end:"2027-01-02"}),3);
assert.equal(planRangeDays({start:"2028-02-28",end:"2028-03-01"}),3);
assert.equal(planRangeDays({start:"2026-03-07",end:"2026-03-09"}),3);
assert.equal(planRangeDays({start:"2026-10-31",end:"2026-11-02"}),3);
assert.equal(planRangeDays({start:"2026-12-18",end:"2026-12-18"}),1);
assert.throws(()=>planRange("2026-12-20","2026-12-18"),RangeError);
assert.throws(()=>planRange("2026-02-29","2026-03-01"),RangeError);
assert.throws(()=>planRange("2026-12-18"),RangeError);
assert.equal(planRangesOverlap({start:"2026-12-18",end:"2026-12-20"},{start:"2026-12-20",end:"2026-12-22"}),true);
assert.equal(planRangesOverlap({start:"2026-12-18",end:"2026-12-20"},{start:"2026-12-21",end:"2026-12-22"}),false);
console.log("Date range regression passed");

assert.deepEqual(defaultWorkPlanRange("2026-12-16"),{start:"2026-12-17",end:"2026-12-17"});
assert.deepEqual(defaultWorkPlanRange("2026-12-31"),{start:"2027-01-01",end:"2027-01-01"});
assert.deepEqual(defaultWorkPlanRange("2028-02-28"),{start:"2028-02-29",end:"2028-02-29"});
assert.deepEqual(workPlanRange("2026-12-18","2026-12-20"),{start:"2026-12-18",end:"2026-12-20"});
assert.equal(isWorkPlanOverdue("2026-12-18","2026-12-20","2026-12-20"),false);
assert.equal(isWorkPlanOverdue("2026-12-18","2026-12-20","2026-12-21"),true);
assert.throws(()=>workPlanRange("2026-12-20","2026-12-18"),RangeError);
console.log("Unified work plan range regression passed");

assert.equal(usDate("2026-12-17"),"12/17/2026");
assert.equal(usDate("2026-01-05"),"01/05/2026");
assert.match(usDateTime("2026-12-17T23:43:00Z","America/New_York"),/^12\/17\/2026 6:43 PM$/);
console.log("US display date regression passed");

assert.equal(BUSINESS_START_DATE,"2026-01-01");
assert.equal(BUSINESS_START_MONTH,"2026-01");
assert.equal(BUSINESS_START_YEAR,2026);
assert.equal(requireBusinessDate("2026-01-01"),"2026-01-01");
assert.throws(()=>requireBusinessDate("2025-12-31"),RangeError);
assert.throws(()=>workPlanRange("2025-12-31","2026-01-02"),RangeError);
assert.deepEqual(businessMonthRange("2026-01"),{start:"2026-01-01",end:"2026-01-31"});
assert.throws(()=>businessMonthRange("2025-12"),RangeError);
assert.equal(usMonth("2026-12"),"12/2026");
console.log("ACF 2026 business epoch and US month labels passed");

// Native browser date controls: no hidden month overlay, locale hints or
// WebKit-internal typography overrides that can blank the date on iOS.
const [styles,uiStyles,html,ui,app]=await Promise.all([
 readFile(new URL("../work/styles.css",import.meta.url),"utf8"),
 readFile(new URL("../work/ui.css",import.meta.url),"utf8"),
 readFile(new URL("../cloud-work.html",import.meta.url),"utf8"),
 readFile(new URL("../work/ui.js",import.meta.url),"utf8"),
 readFile(new URL("../work/app.js",import.meta.url),"utf8")
]);
assert.match(html,/id="monthPick" type="month" min="2026-01"/);
assert.match(html,/id="date" type="date" min="2026-01-01"/);
assert.doesNotMatch(html,/id="monthField"|id="monthDisplay"|lang="en-US"/);
assert.doesNotMatch(uiStyles,/#monthField/);
assert.doesNotMatch(styles,/::-webkit-date-and-time-value|appearance:none|color-scheme:light/);
assert.ok(styles.includes('.recordFilters > input {'));
assert.ok(uiStyles.includes('.uiDateField > input:is([type="date"],[type="month"])'));
assert.match(uiStyles,/\.dateQueryRange \{ display:grid; grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
assert.doesNotMatch(uiStyles,/\.dateQueryRange \{ grid-template-columns:minmax\(0,1fr\)/);
assert.match(ui,/wrapDateInput/);
assert.match(ui,/value>=BUSINESS_START_YEAR;value--/);
assert.match(ui,/defaultDate=""/);
assert.ok(app.includes('defaultDate:today()'));
console.log("Native browser date selection, safe mobile layout and business start date passed");
