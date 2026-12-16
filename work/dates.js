// Calendar dates are ISO civil dates, not elapsed local hours.
const DAY_MS = 86400000;
export function factoryDate(timeZone = "America/New_York", instant = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone, year:"numeric", month:"2-digit", day:"2-digit"}).formatToParts(instant);
  const value = type => parts.find(p => p.type === type).value;
  return [value("year"), value("month"), value("day")].join("-");
}
export function addDays(date, count) {
  return new Date(Date.parse(date) + count * DAY_MS).toISOString().slice(0,10);
}
export function isOverdue(date, today, limit) {
  return limit !== null && (Date.parse(today) - Date.parse(date)) / DAY_MS >= limit;
}
export function periodBounds(type, date) {
  if (type === "day") return {start:date,end:date};
  if (type === "week") {
    const weekday = new Date(date+"T00:00:00Z").getUTCDay();
    const start = addDays(date,-((weekday+6)%7));
    return {start,end:addDays(start,6)};
  }
  if (type === "month") {
    const [year,month] = date.split("-").map(Number);
    return {start:date.slice(0,7)+"-01",end:new Date(Date.UTC(year,month,0)).toISOString().slice(0,10)};
  }
  throw new RangeError("Unknown period type");
}
export function defaultPeriod(type, today) {
  const current = periodBounds(type,today);
  return periodBounds(type,addDays(current.end,1));
}

// Plans remain open through the last civil date of their selected period.
export function isPlanOverdue(type, date, today) {
  return periodBounds(type,date).end < today;
}


// Explicit inclusive date ranges, shared by plans and future arrangements.
export function planRange(type, start, end) {
  const valid = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0,10) === value;
  if (!valid(start)) throw new RangeError("Invalid start date");
  if (type !== "custom") {
    const bounds = periodBounds(type,start);
    if (end !== undefined && end !== bounds.end) throw new RangeError("Invalid period end");
    return bounds;
  }
  if (!valid(end) || end < start) throw new RangeError("Invalid date range");
  return {start,end};
}
export function planRangeDays(range) {
  const bounds = planRange("custom",range.start,range.end);
  return (Date.parse(bounds.end)-Date.parse(bounds.start))/DAY_MS+1;
}
export function planRangesOverlap(a,b) {
  const left=planRange("custom",a.start,a.end), right=planRange("custom",b.start,b.end);
  return left.start<=right.end && right.start<=left.end;
}


// Final work-plan model: a single inclusive civil-date range.
export function workPlanRange(start,end) {
  return planRange("custom",start,end);
}
export function defaultWorkPlanRange(today) {
  const tomorrow=addDays(today,1);
  return workPlanRange(tomorrow,tomorrow);
}
export function isWorkPlanOverdue(start,end,today) {
  return workPlanRange(start,end).end<today;
}
