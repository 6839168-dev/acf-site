// ACF V1 permanent business epoch. Stored values remain ISO; all visible
// short dates use the US four-digit-year format.
export const BUSINESS_START_DATE = "2026-01-01";
export const BUSINESS_START_MONTH = "2026-01";
export const BUSINESS_START_YEAR = 2026;
export function requireBusinessDate(value){
 const range=planRange(value,value);
 if(range.start<BUSINESS_START_DATE)throw new RangeError("Business date before 2026-01-01");
 return value;
}
export function businessDateRange(start,end){
 const range=planRange(start,end);
 requireBusinessDate(range.start);
 return range;
}
export function businessMonthRange(value){
 if(value<BUSINESS_START_MONTH)throw new RangeError("Business month before 2026-01");
 return monthRange(value);
}
export function usMonth(value){
 if(!/^\\d{4}-(0[1-9]|1[0-2])$/.test(value))return String(value??"");
 const [y,m]=value.split("-").map(Number);
 return new Intl.DateTimeFormat("en-US",{month:"short",year:"numeric",timeZone:"UTC"}).format(new Date(Date.UTC(y,m-1,1)));
}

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
// Explicit inclusive date ranges, shared by plans and future arrangements.
export function planRange(start, end) {
  const valid = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().slice(0,10) === value;
  if (!valid(start)) throw new RangeError("Invalid start date");
  if (!valid(end) || end < start) throw new RangeError("Invalid date range");
  return {start,end};
}
export function planRangeDays(range) {
  const bounds = planRange(range.start,range.end);
  return (Date.parse(bounds.end)-Date.parse(bounds.start))/DAY_MS+1;
}
export function planRangesOverlap(a,b) {
  const left=planRange(a.start,a.end), right=planRange(b.start,b.end);
  return left.start<=right.end && right.start<=left.end;
}


// Final work-plan model: a single inclusive civil-date range.
export function workPlanRange(start,end) {
  return businessDateRange(start,end);
}
export function defaultWorkPlanRange(today) {
  const tomorrow=addDays(today,1);
  return workPlanRange(tomorrow,tomorrow);
}
export function isWorkPlanOverdue(start,end,today) {
  return workPlanRange(start,end).end<today;
}

// Shared calendar month bounds for work reports and plan queries.
export function monthRange(month) {
  if(typeof month!=="string"||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new RangeError("Invalid month");
  const start=month+"-01";
  const next=new Date(start+"T00:00:00Z");
  next.setUTCMonth(next.getUTCMonth()+1);
  return planRange(start,addDays(next.toISOString().slice(0,10),-1));
}

// Display dates are always US month/day/year, whatever the UI language;
// ISO strings remain the storage/query format everywhere else.
export function usDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? ""));
  return match ? match[2] + "/" + match[3] + "/" + match[1] : String(value ?? "");
}
export function usDateTime(value, timeZone) {
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return String(value ?? "");
  return new Intl.DateTimeFormat("en-US", {
    ...(timeZone ? {timeZone} : {}),
    month: "2-digit", day: "2-digit", year: "numeric",
    hour: "numeric", minute: "2-digit", hour12:true,
  }).format(instant).replace(/, (?=\\d{1,2}:)/, " ");
}
