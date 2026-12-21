import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const source=await readFile(new URL("../work/permissions.js",import.meta.url),"utf8");
const {accountRole,hasCapability,hasAnyCapability,teamPermissions,administrationPermissions,grantGroups,grantGroupChecked}=await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
const employee={active:true}, leader={active:true,is_leader:true}, admin={active:true,is_admin:true};
assert.equal(accountRole(employee),"员工");
assert.equal(accountRole(leader),"领导");
assert.equal(accountRole(admin),"管理员");
assert.equal(accountRole(employee,true),"管理员");
assert.equal(hasCapability(employee,["can_view_team_reports"],"can_view_team_reports"),true);
assert.equal(hasCapability(employee,["can_view_team_reports"],"can_export_reports"),false);
assert.equal(hasCapability({...admin,active:false},[],"can_view_team_reports"),false);
assert.equal(hasAnyCapability(employee,["can_view_team_reports"],teamPermissions),true);
assert.equal(hasAnyCapability(employee,["can_view_team_reports"],administrationPermissions),false);
assert.equal(hasCapability(admin,[],"can_view_team_reports"),true);
// Team entry includes export; administrator-only caps open no tab.
assert.equal(hasAnyCapability(employee,["can_export_reports"],teamPermissions),true);
assert.equal(hasAnyCapability(employee,["can_clean_test_data"],administrationPermissions),false);
assert.equal(hasAnyCapability(employee,["can_retire_accounts"],administrationPermissions),false);
assert.equal(hasCapability(employee,["can_retire_accounts"],"can_retire_accounts"),false);
assert.equal(hasCapability(leader,["can_retire_accounts"],"can_retire_accounts"),true);
assert.equal(hasCapability(leader,[],"can_retire_accounts"),false);
// Ten merged groups, leaders hold the first five, partial grant shows checked.
assert.equal(grantGroups.length,10);
assert.deepEqual(grantGroups.map(g=>Boolean(g.leaderFixed)),[true,true,true,true,true,false,false,false,false,false]);
assert.equal(grantGroupChecked(["can_read_logs"],grantGroups[0]),true);
assert.equal(grantGroupChecked([],grantGroups[0]),false);
console.log("Permission helper regression passed");
