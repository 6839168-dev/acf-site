// A reminder belongs to the account and refresh that rendered it.
export function guardReminderAction(current,run){
  return (...args)=>{if(current())return run(...args);};
}
