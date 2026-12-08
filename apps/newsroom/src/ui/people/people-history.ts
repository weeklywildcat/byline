"use client";

import { createHistoryGuard } from "../shell/history-guard";

// Site tabs and the embedded People editor must share marked history entries.
// Otherwise browsers without Navigation API indexes cannot distinguish Forward
// to another Site tab from Back out of the editor.
export const peopleHistory = createHistoryGuard("bylinePeople");
