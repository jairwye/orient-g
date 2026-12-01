import test from "node:test";
import assert from "node:assert/strict";

import {
  isDeptDefaultFolderUser,
  pickDeptDefaultFolderName,
} from "../app/knowledge/lib/default_folders.js";

test("pickDeptDefaultFolderName returns null when username not allowlisted", () => {
  const prev = process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES;
  process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES = "ops_protected_lead";
  try {
    assert.equal(
      pickDeptDefaultFolderName({
        username: "alice",
        existingNames: [],
        candidates: ["合同管理", "合同台账"],
      }),
      null,
    );
    assert.equal(isDeptDefaultFolderUser("alice"), false);
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES;
    else process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES = prev;
  }
});

test("pickDeptDefaultFolderName picks first missing candidate for allowlisted user", () => {
  const prev = process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES;
  process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES = "ops_protected_lead";
  try {
    assert.equal(
      pickDeptDefaultFolderName({
        username: "ops_protected_lead",
        existingNames: ["财务报表"],
        candidates: ["合同管理", "合同台账"],
      }),
      "合同管理",
    );
    assert.equal(
      pickDeptDefaultFolderName({
        username: "ops_protected_lead",
        existingNames: ["合同管理"],
        candidates: ["合同管理", "合同台账"],
      }),
      "合同台账",
    );
  } finally {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES;
    else process.env.NEXT_PUBLIC_DEPT_DEFAULT_FOLDER_USERNAMES = prev;
  }
});
