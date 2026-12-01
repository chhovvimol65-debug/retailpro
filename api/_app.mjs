// src/server-app.ts
import "dotenv/config";
import express from "express";
import { z as z4 } from "zod";

// src/lib/errors/app-error.ts
var ERROR_CATALOG = {
  AUTH_UNAUTHORIZED: {
    httpStatus: 401,
    category: "AUTHENTICATION",
    isRetryable: false,
    messages: {
      en: "Authentication is required to access this resource.",
      km: "\u178F\u1798\u17D2\u179A\u17BC\u179C\u17B1\u17D2\u1799\u1785\u17BC\u179B\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB\u1782\u178E\u1793\u17B8\u1787\u17B6\u1798\u17BB\u1793\u179F\u17B7\u1793\u17D4"
    }
  },
  AUTH_FORBIDDEN: {
    httpStatus: 403,
    category: "AUTHORIZATION",
    isRetryable: false,
    messages: {
      en: "You do not have permission to perform this action.",
      km: "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7\u17A2\u1793\u17BB\u179C\u178F\u17D2\u178F\u179F\u1780\u1798\u17D2\u1798\u1797\u17B6\u1796\u1793\u17C1\u17C7\u1791\u17C1\u17D4"
    }
  },
  AUTH_SESSION_REVOKED: {
    httpStatus: 401,
    category: "AUTHENTICATION",
    isRetryable: false,
    messages: {
      en: "Your session has expired or was terminated. Please sign in again.",
      km: "\u179F\u1798\u17D0\u1799\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB\u179A\u1794\u179F\u17CB\u17A2\u17D2\u1793\u1780\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u1789\u17D2\u1785\u1794\u17CB\u17D4 \u179F\u17BC\u1798\u1785\u17BC\u179B\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4"
    }
  },
  VALIDATION_FAILED: {
    httpStatus: 400,
    category: "VALIDATION",
    isRetryable: false,
    messages: {
      en: "The submitted data failed validation checks.",
      km: "\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u178A\u17C2\u179B\u1794\u17B6\u1793\u1794\u1789\u17D2\u1785\u17BC\u179B\u1798\u17B7\u1793\u178F\u17D2\u179A\u17B9\u1798\u178F\u17D2\u179A\u17BC\u179C\u178F\u17B6\u1798\u179B\u1780\u17D2\u1781\u1781\u178E\u17D2\u178C\u1791\u17C1\u17D4"
    }
  },
  LAST_ADMIN_PROTECTED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Cannot remove or deactivate the final active Admin account.",
      km: "\u1798\u17B7\u1793\u17A2\u17B6\u1785\u179B\u17BB\u1794 \u17AC\u1794\u17B7\u1791\u178A\u17C6\u178E\u17BE\u179A\u1780\u17B6\u179A\u1782\u178E\u1793\u17B8 Admin \u179F\u1780\u1798\u17D2\u1798\u1785\u17BB\u1784\u1780\u17D2\u179A\u17C4\u1799\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    }
  },
  STOCK_INSUFFICIENT: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Insufficient available stock for this operation. Negative inventory is not permitted.",
      km: "\u179F\u17D2\u178F\u17BB\u1780\u178A\u17C2\u179B\u1798\u17B6\u1793\u1798\u17B7\u1793\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u17B6\u1793\u17CB\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u1793\u17C1\u17C7\u1791\u17C1\u17D4 \u1798\u17B7\u1793\u17A2\u1793\u17BB\u1789\u17D2\u1789\u17B6\u178F\u17B1\u17D2\u1799\u179F\u17D2\u178F\u17BB\u1780\u17A2\u179C\u17B7\u1787\u17D2\u1787\u1798\u17B6\u1793\u17A1\u17BE\u1799\u17D4"
    }
  },
  SELF_APPROVAL_FORBIDDEN: {
    httpStatus: 403,
    category: "AUTHORIZATION",
    isRetryable: false,
    messages: {
      en: "Requesters cannot approve their own submission.",
      km: "\u17A2\u17D2\u1793\u1780\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u1798\u17B7\u1793\u17A2\u17B6\u1785\u17A2\u1793\u17BB\u1798\u17D0\u178F\u179F\u17C6\u178E\u17BE\u179A\u1794\u179F\u17CB\u1781\u17D2\u179B\u17BD\u1793\u17AF\u1784\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    }
  },
  CAPACITY_EXCEEDED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Selected warehouse location exceeds configured PCS, volume, or weight capacity.",
      km: "\u1791\u17B8\u178F\u17B6\u17C6\u1784\u1783\u17D2\u179B\u17B6\u17C6\u1784\u178A\u17C2\u179B\u1794\u17B6\u1793\u1787\u17D2\u179A\u17BE\u179F\u179A\u17BE\u179F\u179B\u17BE\u179F\u1785\u17C6\u178E\u17BB\u17C7 PCS \u1798\u17B6\u178C \u17AC\u1791\u1798\u17D2\u1784\u1793\u17CB\u178A\u17C2\u179B\u1794\u17B6\u1793\u1780\u17C6\u178E\u178F\u17CB\u17D4"
    }
  },
  COUNT_SESSION_LOCKED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Operations are temporarily locked by an active Mode A Stock Count session.",
      km: "\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1785\u17B6\u1780\u17CB\u179F\u17C4\u1787\u17B6\u1794\u178E\u17D2\u178F\u17C4\u17C7\u17A2\u17B6\u179F\u1793\u17D2\u1793\u178A\u17C4\u1799\u179F\u17B6\u179A\u179C\u1782\u17D2\u1782\u179A\u17B6\u1794\u17CB\u179F\u17D2\u178F\u17BB\u1780 Mode A \u1780\u17C6\u1796\u17BB\u1784\u178A\u17C6\u178E\u17BE\u179A\u1780\u17B6\u179A\u17D4"
    }
  },
  BUDGET_EXCEEDED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Purchase amount exceeds the remaining available purchase budget.",
      km: "\u1791\u17B9\u1780\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789\u179B\u17BE\u179F\u1796\u17B8\u1790\u179C\u17B7\u1780\u17B6\u178A\u17C2\u179B\u1793\u17C5\u179F\u179B\u17CB\u17D4"
    }
  },
  OVER_RECEIVING_FORBIDDEN: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Received quantity exceeds the remaining ordered quantity on this purchase order.",
      km: "\u1785\u17C6\u1793\u17BD\u1793\u1791\u1791\u17BD\u179B\u1791\u17C6\u1793\u17B7\u1789\u179B\u17BE\u179F\u1796\u17B8\u1785\u17C6\u1793\u17BD\u1793\u178A\u17C2\u179B\u1794\u17B6\u1793\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789\u1793\u17C5\u179F\u179B\u17CB\u17D4"
    }
  },
  OVER_RETURN_FORBIDDEN: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Return quantity exceeds the eligible received or sold quantity.",
      km: "\u1785\u17C6\u1793\u17BD\u1793\u1794\u17D2\u179A\u1782\u179B\u17CB\u178F\u17D2\u179A\u17A1\u1794\u17CB\u179B\u17BE\u179F\u1796\u17B8\u1785\u17C6\u1793\u17BD\u1793\u1791\u17C6\u1793\u17B7\u1789\u178A\u17C2\u179B\u17A2\u17B6\u1785\u1794\u17D2\u179A\u1782\u179B\u17CB\u179C\u17B7\u1789\u1794\u17B6\u1793\u17D4"
    }
  },
  REVISION_PENDING_CONFLICT: {
    httpStatus: 409,
    category: "CONFLICT",
    isRetryable: false,
    messages: {
      en: "A pending revision already exists for this purchase order.",
      km: "\u1798\u17B6\u1793\u179F\u17C6\u178E\u17BE\u1780\u17C2\u1794\u17D2\u179A\u17C2\u1780\u17B6\u179A\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789\u1780\u17C6\u1796\u17BB\u1784\u179A\u1784\u17CB\u1785\u17B6\u17C6\u17A2\u1793\u17BB\u1798\u17D0\u178F\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
    }
  },
  CREDIT_LIMIT_EXCEEDED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Customer available credit is insufficient for this unpaid balance.",
      km: "\u17A5\u178E\u1791\u17B6\u1793\u178A\u17C2\u179B\u1793\u17C5\u179F\u179B\u17CB\u179A\u1794\u179F\u17CB\u17A2\u178F\u17B7\u1790\u17B7\u1787\u1793\u1798\u17B7\u1793\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u17B6\u1793\u17CB\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u1780\u17B6\u179A\u1787\u17C6\u1796\u17B6\u1780\u17CB\u1793\u17C1\u17C7\u1791\u17C1\u17D4"
    }
  },
  WALK_IN_CREDIT_FORBIDDEN: {
    httpStatus: 400,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Walk-in customers must complete full immediate payment.",
      km: "\u17A2\u178F\u17B7\u1790\u17B7\u1787\u1793\u1791\u17BC\u1791\u17C5 (Walk-in) \u178F\u17D2\u179A\u17BC\u179C\u1794\u1784\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1796\u17C1\u1789\u1797\u17D2\u179B\u17B6\u1798\u17D7 \u1798\u17B7\u1793\u17A2\u1793\u17BB\u1789\u17D2\u1789\u17B6\u178F\u17B1\u17D2\u1799\u1787\u17C6\u1796\u17B6\u1780\u17CB\u1791\u17C1\u17D4"
    }
  },
  DISCOUNT_LIMIT_EXCEEDED: {
    httpStatus: 403,
    category: "AUTHORIZATION",
    isRetryable: false,
    messages: {
      en: "Requested discount exceeds the configured limit for your role.",
      km: "\u1780\u17B6\u179A\u1794\u1789\u17D2\u1785\u17BB\u17C7\u178F\u1798\u17D2\u179B\u17C3\u178A\u17C2\u179B\u1794\u17B6\u1793\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u179B\u17BE\u179F\u1796\u17B8\u1780\u1798\u17D2\u179A\u17B7\u178F\u1780\u17C6\u178E\u178F\u17CB\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u178F\u17BD\u1793\u17B6\u1791\u17B8\u179A\u1794\u179F\u17CB\u17A2\u17D2\u1793\u1780\u17D4"
    }
  },
  CASH_SESSION_ALREADY_OPEN: {
    httpStatus: 409,
    category: "CONFLICT",
    isRetryable: false,
    messages: {
      en: "Only one active cash session is allowed per register at a time.",
      km: "\u1794\u1789\u17D2\u1787\u179A\u1782\u17B7\u178F\u179B\u17BB\u1799\u1793\u17B8\u1798\u17BD\u1799\u17D7\u17A2\u1793\u17BB\u1789\u17D2\u1789\u17B6\u178F\u17B1\u17D2\u1799\u1794\u17BE\u1780\u179C\u1782\u17D2\u1782\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u179F\u1780\u1798\u17D2\u1798\u178F\u17C2\u1798\u17BD\u1799\u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7\u1780\u17D2\u1793\u17BB\u1784\u1796\u17C1\u179B\u178F\u17C2\u1798\u17BD\u1799\u17D4"
    }
  },
  CASH_SESSION_CLOSED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "This cash session is closed and cannot accept new transactions.",
      km: "\u179C\u1782\u17D2\u1782\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u17B7\u1791\u179A\u17BD\u1785\u17A0\u17BE\u1799 \u1798\u17B7\u1793\u17A2\u17B6\u1785\u1791\u1791\u17BD\u179B\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u1790\u17D2\u1798\u17B8\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    }
  },
  SALE_ALREADY_VOIDED: {
    httpStatus: 409,
    category: "CONFLICT",
    isRetryable: false,
    messages: {
      en: "This sale invoice is already voided or has an active void decision.",
      km: "\u179C\u17B7\u1780\u17D2\u1780\u1799\u1794\u178F\u17D2\u179A\u179B\u1780\u17CB\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u17C4\u17C7\u1794\u1784\u17CB\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
    }
  },
  REFERENCED_RECORD_PROTECTED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "This record is referenced by existing history and cannot be deleted; deactivate it instead.",
      km: "\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB\u1780\u17D2\u1793\u17BB\u1784\u1794\u17D2\u179A\u179C\u178F\u17D2\u178F\u17B7\u179A\u17BD\u1785\u17A0\u17BE\u1799 \u1798\u17B7\u1793\u17A2\u17B6\u1785\u179B\u17BB\u1794\u1794\u17B6\u1793\u1791\u17C1; \u179F\u17BC\u1798\u1795\u17D2\u17A2\u17B6\u1780\u178A\u17C6\u178E\u17BE\u179A\u1780\u17B6\u179A\u1787\u17C6\u1793\u17BD\u179F\u179C\u17B7\u1789\u17D4"
    }
  },
  CONFLICT_DUPLICATE: {
    httpStatus: 409,
    category: "CONFLICT",
    isRetryable: false,
    messages: {
      en: "A record with this unique identifier already exists.",
      km: "\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u178A\u17C2\u179B\u1798\u17B6\u1793\u179B\u17C1\u1781\u179F\u1798\u17D2\u1782\u17B6\u179B\u17CB\u1793\u17C1\u17C7\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
    }
  },
  NOT_FOUND: {
    httpStatus: 404,
    category: "NOT_FOUND",
    isRetryable: false,
    messages: {
      en: "The requested record could not be found.",
      km: "\u179A\u1780\u1798\u17B7\u1793\u1783\u17BE\u1789\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u178A\u17C2\u179B\u1794\u17B6\u1793\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u1791\u17C1\u17D4"
    }
  },
  PAYMENT_AMBIGUOUS_STATE: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Payment status could not be confirmed. Do not retry automatically without verifying allocations.",
      km: "\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1794\u1789\u17D2\u1787\u17B6\u1780\u17CB\u179F\u17D2\u1790\u17B6\u1793\u1797\u17B6\u1796\u1791\u17BC\u1791\u17B6\u178F\u17CB\u1794\u17B6\u1793\u1791\u17C1\u17D4 \u179F\u17BC\u1798\u1795\u17D2\u1791\u17C0\u1784\u1795\u17D2\u1791\u17B6\u178F\u17CB\u1780\u17B6\u179A\u1794\u17C2\u1784\u1785\u17C2\u1780\u1798\u17BB\u1793\u1793\u17B9\u1784\u179F\u17B6\u1780\u179B\u17D2\u1794\u1784\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4"
    }
  },
  OVERPAYMENT_FORBIDDEN: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Payment or allocation amount exceeds the remaining unpaid obligation balance.",
      km: "\u1785\u17C6\u1793\u17BD\u1793\u1791\u17B9\u1780\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1791\u17BC\u1791\u17B6\u178F\u17CB \u17AC\u1780\u17B6\u179A\u1794\u17C2\u1784\u1785\u17C2\u1780\u179B\u17BE\u179F\u1796\u17B8\u179F\u1798\u178F\u17BB\u179B\u17D2\u1799\u1794\u17C6\u178E\u17BB\u179B\u178A\u17C2\u179B\u1793\u17C5\u179F\u179B\u17CB\u17D4"
    }
  },
  PAYMENT_REVERSED: {
    httpStatus: 409,
    category: "CONFLICT",
    isRetryable: false,
    messages: {
      en: "This payment has already been reversed.",
      km: "\u1780\u17B6\u179A\u1791\u17BC\u1791\u17B6\u178F\u17CB\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u178F\u17D2\u179A\u17A1\u1794\u17CB\u179C\u17B7\u1789\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
    }
  },
  UNBALANCED_JOURNAL_ENTRY: {
    httpStatus: 400,
    category: "VALIDATION",
    isRetryable: false,
    messages: {
      en: "Journal entry is unbalanced: Total Debit must equal Total Credit.",
      km: "\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u1782\u178E\u1793\u17C1\u1799\u17D2\u1799\u1798\u17B7\u1793\u1798\u17B6\u1793\u178F\u17BB\u179B\u17D2\u1799\u1797\u17B6\u1796\u1791\u17C1\u17D6 \u179F\u179A\u17BB\u1794\u17A5\u178E\u1796\u1793\u17D2\u1792 (Debit) \u178F\u17D2\u179A\u17BC\u179C\u178F\u17C2\u179F\u17D2\u1798\u17BE\u1793\u17B9\u1784\u179F\u179A\u17BB\u1794\u17A5\u178E\u1791\u17B6\u1793 (Credit)\u17D4"
    }
  },
  FINANCIAL_PERIOD_CLOSED: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "The target financial period is closed and locked against new postings.",
      km: "\u1782\u17D2\u179A\u17B6\u1782\u178E\u1793\u17C1\u1799\u17D2\u1799\u1782\u17C4\u179B\u178A\u17C5\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u17B7\u1791\u179A\u17BD\u1785\u17A0\u17BE\u1799 \u1798\u17B7\u1793\u17A2\u17B6\u1785\u1780\u178F\u17CB\u178F\u17D2\u179A\u17B6\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u1790\u17D2\u1798\u17B8\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    }
  },
  DUPLICATE_LEDGER_POSTING: {
    httpStatus: 409,
    category: "CONFLICT",
    isRetryable: false,
    messages: {
      en: "A ledger journal entry already exists for this transaction reference.",
      km: "\u1780\u17C6\u178E\u178F\u17CB\u178F\u17D2\u179A\u17B6\u1782\u178E\u1793\u17C1\u1799\u17D2\u1799\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u1793\u17C1\u17C7\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
    }
  },
  FILE_TYPE_NOT_ALLOWED: {
    httpStatus: 400,
    category: "VALIDATION",
    isRetryable: false,
    messages: {
      en: "Uploaded file type is not permitted by storage policy.",
      km: "\u1794\u17D2\u179A\u1797\u17C1\u1791\u17AF\u1780\u179F\u17B6\u179A\u178A\u17C2\u179B\u1794\u17B6\u1793\u1795\u17D2\u1791\u17BB\u1780\u17A1\u17BE\u1784\u1798\u17B7\u1793\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u17A2\u1793\u17BB\u1789\u17D2\u1789\u17B6\u178F\u178F\u17B6\u1798\u1782\u17C4\u179B\u1780\u17B6\u179A\u178E\u17CD\u1794\u17D2\u179A\u1796\u17D0\u1793\u17D2\u1792\u1791\u17C1\u17D4"
    }
  },
  FILE_TOO_LARGE: {
    httpStatus: 400,
    category: "VALIDATION",
    isRetryable: false,
    messages: {
      en: "Uploaded file exceeds the configured maximum file size limit.",
      km: "\u1791\u17C6\u17A0\u17C6\u17AF\u1780\u179F\u17B6\u179A\u179B\u17BE\u179F\u1796\u17B8\u178A\u17C2\u1793\u1780\u17C6\u178E\u178F\u17CB\u17A2\u178F\u17B7\u1794\u179A\u1798\u17B6\u178A\u17C2\u179B\u1794\u17B6\u1793\u1780\u17C6\u178E\u178F\u17CB\u17D4"
    }
  },
  BACKUP_INVALID: {
    httpStatus: 409,
    category: "BUSINESS_RULE",
    isRetryable: false,
    messages: {
      en: "Backup validation or schema compatibility check failed.",
      km: "\u1780\u17B6\u179A\u1795\u17D2\u1791\u17C0\u1784\u1795\u17D2\u1791\u17B6\u178F\u17CB\u17AF\u1780\u179F\u17B6\u179A\u1794\u1798\u17D2\u179A\u17BB\u1784\u1791\u17BB\u1780 \u17AC\u1797\u17B6\u1796\u1786\u1794\u1782\u17D2\u1793\u17B6\u1798\u17B7\u1793\u1787\u17C4\u1782\u1787\u17D0\u1799\u1791\u17C1\u17D4"
    }
  },
  CONFIG_MISSING: {
    httpStatus: 503,
    category: "INFRASTRUCTURE",
    isRetryable: true,
    messages: {
      en: "Required external service configuration is missing.",
      km: "\u1781\u17D2\u179C\u17C7\u1780\u17B6\u179A\u1780\u17C6\u178E\u178F\u17CB\u179A\u1785\u1793\u17B6\u179F\u1798\u17D2\u1796\u17D0\u1793\u17D2\u1792\u179F\u17C1\u179C\u17B6\u1780\u1798\u17D2\u1798\u1781\u17B6\u1784\u1780\u17D2\u179A\u17C5\u178A\u17C2\u179B\u1785\u17B6\u17C6\u1794\u17B6\u1785\u17CB\u17D4"
    }
  },
  RATE_LIMITED: {
    httpStatus: 429,
    category: "INFRASTRUCTURE",
    isRetryable: true,
    messages: {
      en: "Too many requests. Please wait a moment before trying again.",
      km: "\u179F\u17C6\u178E\u17BE\u1785\u17D2\u179A\u17BE\u1793\u1796\u17C1\u1780\u17D4 \u179F\u17BC\u1798\u179A\u1784\u17CB\u1785\u17B6\u17C6\u1794\u1793\u17D2\u178F\u17B7\u1785 \u1798\u17BB\u1793\u1796\u17C1\u179B\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4"
    }
  },
  PAYLOAD_TOO_LARGE: {
    httpStatus: 413,
    category: "VALIDATION",
    isRetryable: false,
    messages: {
      en: "Request payload exceeds the maximum allowed size limit.",
      km: "\u1791\u17C6\u17A0\u17C6\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u179F\u17C6\u178E\u17BE\u179B\u17BE\u179F\u1796\u17B8\u178A\u17C2\u1793\u1780\u17C6\u178E\u178F\u17CB\u17A2\u178F\u17B7\u1794\u179A\u1798\u17B6\u178A\u17C2\u179B\u17A2\u1793\u17BB\u1789\u17D2\u1789\u17B6\u178F\u17D4"
    }
  },
  INTERNAL_ERROR: {
    httpStatus: 500,
    category: "INFRASTRUCTURE",
    isRetryable: false,
    messages: {
      en: "An unexpected system error occurred. Please try again.",
      km: "\u1798\u17B6\u1793\u1794\u1789\u17D2\u17A0\u17B6\u1794\u17D2\u179A\u1796\u17D0\u1793\u17D2\u1792\u1780\u17BE\u178F\u17A1\u17BE\u1784\u17D4 \u179F\u17BC\u1798\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4"
    }
  }
};
var AppError = class extends Error {
  constructor(code, options) {
    const def = ERROR_CATALOG[code];
    const resolvedMessages = {
      en: options?.messages?.en ?? options?.message ?? def.messages.en,
      km: options?.messages?.km ?? def.messages.km
    };
    super(resolvedMessages.en, { cause: options?.cause });
    this.name = "AppError";
    this.code = code;
    this.category = def.category;
    this.httpStatus = def.httpStatus;
    this.isRetryable = def.isRetryable;
    this.messages = resolvedMessages;
    this.details = options?.details;
  }
  toPublicPayload(locale = "km") {
    return {
      ok: false,
      error: {
        code: this.code,
        category: this.category,
        message: this.messages[locale],
        messages: this.messages,
        isRetryable: this.isRetryable,
        ...this.details ? { details: this.details } : {}
      }
    };
  }
};
function normalizeUnknownError(error) {
  if (error instanceof AppError) {
    return error;
  }
  if (error && typeof error === "object") {
    const bodyErr = error;
    if (bodyErr.type === "entity.too.large" || bodyErr.status === 413 || bodyErr.statusCode === 413) {
      return new AppError("PAYLOAD_TOO_LARGE", { cause: error });
    }
    if (bodyErr.type === "entity.parse.failed") {
      return new AppError("VALIDATION_FAILED", {
        messages: {
          en: "Malformed JSON request body.",
          km: "\u1791\u1798\u17D2\u179A\u1784\u17CB\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799 JSON \u1798\u17B7\u1793\u178F\u17D2\u179A\u17B9\u1798\u178F\u17D2\u179A\u17BC\u179C\u1791\u17C1\u17D4"
        },
        cause: error
      });
    }
  }
  return new AppError("INTERNAL_ERROR", { cause: error });
}

// src/lib/logging/logger.ts
var SENSITIVE_KEY_PATTERN = /(password|passcode|token|secret|service_role|authorization|apikey|api_key|cookie|credential|private_key)/i;
var REDACTED = "[REDACTED]";
function redactSensitiveData(value, depth = 0) {
  if (depth > 6) {
    return "[MAX_DEPTH]";
  }
  if (value === null || value === void 0) {
    return value;
  }
  if (typeof value === "string") {
    if (/^bearer\s+/i.test(value) || /^eyJ[A-Za-z0-9_-]+\./.test(value)) {
      return REDACTED;
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message
    };
  }
  if (typeof value === "object") {
    const output = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        output[key] = REDACTED;
      } else {
        output[key] = redactSensitiveData(entry, depth + 1);
      }
    }
    return output;
  }
  return value;
}
function createLogEntry(level, module, event, data) {
  return {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    level,
    module,
    event,
    ...data ? { data: redactSensitiveData(data) } : {}
  };
}
var logger = {
  info(module, event, data) {
    const entry = createLogEntry("info", module, event, data);
    console.info(JSON.stringify(entry));
  },
  warn(module, event, data) {
    const entry = createLogEntry("warn", module, event, data);
    console.warn(JSON.stringify(entry));
  },
  error(module, event, data) {
    const entry = createLogEntry("error", module, event, data);
    console.error(JSON.stringify(entry));
  }
};

// src/lib/permissions/rbac.ts
var PERMISSION_CATALOG = [
  { key: "dashboard.view", module: "dashboard", labelEn: "View Dashboard", labelKm: "\u1798\u17BE\u179B\u1795\u17D2\u1791\u17B6\u17C6\u1784\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u1784" },
  { key: "products.view", module: "products", labelEn: "View Products", labelKm: "\u1798\u17BE\u179B\u1791\u17C6\u1793\u17B7\u1789" },
  { key: "products.create", module: "products", labelEn: "Create Products", labelKm: "\u1794\u1784\u17D2\u1780\u17BE\u178F\u1791\u17C6\u1793\u17B7\u1789" },
  { key: "products.edit", module: "products", labelEn: "Edit Products", labelKm: "\u1780\u17C2\u1794\u17D2\u179A\u17C2\u1791\u17C6\u1793\u17B7\u1789" },
  { key: "products.delete", module: "products", labelEn: "Deactivate Products", labelKm: "\u1794\u17B7\u1791\u178A\u17C6\u178E\u17BE\u179A\u1780\u17B6\u179A\u1791\u17C6\u1793\u17B7\u1789" },
  { key: "inventory.view", module: "inventory", labelEn: "View Inventory", labelKm: "\u1798\u17BE\u179B\u179F\u17D2\u178F\u17BB\u1780" },
  { key: "inventory.adjust", module: "inventory", labelEn: "Request Stock Adjustment", labelKm: "\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u1780\u17C2\u178F\u1798\u17D2\u179A\u17BC\u179C\u179F\u17D2\u178F\u17BB\u1780" },
  { key: "inventory.approve", module: "inventory", labelEn: "Approve Stock Adjustment", labelKm: "\u17A2\u1793\u17BB\u1798\u17D0\u178F\u1780\u17C2\u178F\u1798\u17D2\u179A\u17BC\u179C\u179F\u17D2\u178F\u17BB\u1780" },
  { key: "purchases.view", module: "purchases", labelEn: "View Purchases", labelKm: "\u1798\u17BE\u179B\u1780\u17B6\u179A\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789" },
  { key: "purchases.create", module: "purchases", labelEn: "Create Purchase Orders", labelKm: "\u1794\u1784\u17D2\u1780\u17BE\u178F\u1780\u17B6\u179A\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789" },
  { key: "purchases.approve", module: "purchases", labelEn: "Approve Purchase Orders", labelKm: "\u17A2\u1793\u17BB\u1798\u17D0\u178F\u1780\u17B6\u179A\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789" },
  { key: "pos.access", module: "pos", labelEn: "Access POS Checkout", labelKm: "\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB POS" },
  { key: "pos.discount", module: "pos", labelEn: "Apply POS Discounts", labelKm: "\u1795\u17D2\u178F\u179B\u17CB\u1780\u17B6\u179A\u1794\u1789\u17D2\u1785\u17BB\u17C7\u178F\u1798\u17D2\u179B\u17C3 POS" },
  { key: "sales.void", module: "sales", labelEn: "Void Sales Invoices", labelKm: "\u1794\u17C4\u17C7\u1794\u1784\u17CB\u179C\u17B7\u1780\u17D2\u1780\u1799\u1794\u178F\u17D2\u179A\u179B\u1780\u17CB" },
  { key: "expenses.create", module: "expenses", labelEn: "Create Expenses", labelKm: "\u1794\u1784\u17D2\u1780\u17BE\u178F\u1785\u17C6\u178E\u17B6\u1799" },
  { key: "expenses.approve", module: "expenses", labelEn: "Approve Expenses", labelKm: "\u17A2\u1793\u17BB\u1798\u17D0\u178F\u1785\u17C6\u178E\u17B6\u1799" },
  { key: "payments.supplier.create", module: "finance", labelEn: "Pay Suppliers & Shipping", labelKm: "\u1791\u17BC\u1791\u17B6\u178F\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u17A2\u17D2\u1793\u1780\u1795\u17D2\u1782\u178F\u17CB\u1795\u17D2\u1782\u1784\u17CB \u1793\u17B7\u1784\u178A\u17B9\u1780\u1787\u1789\u17D2\u1787\u17BC\u1793" },
  { key: "reports.view", module: "reports", labelEn: "View Financial Reports", labelKm: "\u1798\u17BE\u179B\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u17A0\u17B7\u179A\u1789\u17D2\u1789\u179C\u178F\u17D2\u1790\u17BB" },
  { key: "reports.export", module: "reports", labelEn: "Export PDF & Excel", labelKm: "\u1793\u17B6\u17C6\u1785\u17C1\u1789 PDF \u1793\u17B7\u1784 Excel" },
  { key: "users.manage", module: "users", labelEn: "Manage Users", labelKm: "\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u1784\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB" },
  { key: "roles.manage", module: "roles", labelEn: "Manage Roles & Permissions", labelKm: "\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u1784\u178F\u17BD\u1793\u17B6\u1791\u17B8 \u1793\u17B7\u1784\u179F\u17B7\u1791\u17D2\u1792\u17B7" },
  { key: "settings.manage", module: "settings", labelEn: "Manage System Settings", labelKm: "\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u1784\u1780\u17B6\u179A\u1780\u17C6\u178E\u178F\u17CB\u1794\u17D2\u179A\u1796\u17D0\u1793\u17D2\u1792" },
  { key: "audit.view", module: "audit", labelEn: "View Audit Logs", labelKm: "\u1798\u17BE\u179B\u1780\u17C6\u178E\u178F\u17CB\u178F\u17D2\u179A\u17B6\u179F\u179C\u1793\u1780\u1798\u17D2\u1798" },
  { key: "backups.manage", module: "backups", labelEn: "Manage Backups", labelKm: "\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u1784\u1780\u17B6\u179A\u1794\u1798\u17D2\u179A\u17BB\u1784\u1791\u17BB\u1780" }
];
var DEFAULT_ROLE_PERMISSIONS = {
  admin: PERMISSION_CATALOG.map((p) => p.key),
  manager: [
    "dashboard.view",
    "products.view",
    "products.create",
    "products.edit",
    "inventory.view",
    "inventory.adjust",
    "inventory.approve",
    "purchases.view",
    "purchases.create",
    "purchases.approve",
    "pos.access",
    "pos.discount",
    "sales.void",
    "expenses.create",
    "expenses.approve",
    "payments.supplier.create",
    "reports.view",
    "reports.export",
    "audit.view"
  ],
  cashier: ["dashboard.view", "products.view", "inventory.view", "pos.access"],
  stock_keeper: [
    "dashboard.view",
    "products.view",
    "products.create",
    "products.edit",
    "inventory.view",
    "inventory.adjust",
    "purchases.view",
    "purchases.create"
  ]
};
function evaluatePermission(rolePermissions, userOverrides, targetPermission) {
  const userDeny = userOverrides.find(
    (entry) => entry.permissionKey === targetPermission && entry.effect === "DENY"
  );
  if (userDeny) {
    return { allowed: false, source: "USER_DENY" };
  }
  const userAllow = userOverrides.find(
    (entry) => entry.permissionKey === targetPermission && entry.effect === "ALLOW"
  );
  if (userAllow) {
    return { allowed: true, source: "USER_ALLOW" };
  }
  if (rolePermissions.includes(targetPermission)) {
    return { allowed: true, source: "ROLE_ALLOW" };
  }
  return { allowed: false, source: "DEFAULT_DENY" };
}
function assertNotLastActiveAdmin(params) {
  if (params.targetIsCurrentlyActiveAdmin && !params.targetWillRemainActiveAdmin && params.totalActiveAdmins <= 1) {
    throw new AppError("LAST_ADMIN_PROTECTED");
  }
}

// src/lib/supabase/public-env.ts
function isMaskedOrMalformedSupabaseKey(key) {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (/[•*]/.test(trimmed)) return true;
  if (/[^\x21-\x7E]/.test(trimmed)) return true;
  return false;
}
function decodeBase64UrlToUtf8(input) {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(normalized.length + (4 - normalized.length % 4) % 4, "=");
  if (typeof globalThis.atob === "function") {
    const binary = globalThis.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(padded, "base64").toString("utf8");
  }
  return "";
}
function isSecretSupabaseKey(key) {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("sb_secret_")) return true;
  const parts = trimmed.split(".");
  if (parts.length === 3 && parts[1]) {
    try {
      const payloadJson = decodeBase64UrlToUtf8(parts[1]);
      if (payloadJson) {
        const payload = JSON.parse(payloadJson);
        if (payload.role === "service_role") {
          return true;
        }
      }
    } catch {
    }
  }
  return false;
}
var EXCLUDED_SUPABASE_URL_KEYS = /* @__PURE__ */ new Set([
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_URL_NON_POOLING"
]);
function isSafePrefixedPublicUrlKey(key) {
  if (EXCLUDED_SUPABASE_URL_KEYS.has(key)) return false;
  return /^[A-Z0-9_]+_SUPABASE_URL$/.test(key);
}
function isSafePrefixedPublicAnonKey(key) {
  return /^[A-Z0-9_]+_SUPABASE_(ANON|PUBLISHABLE)_KEY$/.test(key);
}
function isServerSecretKeyName(key) {
  if (key === "SUPABASE_SERVICE_ROLE_KEY" || key === "SUPABASE_SECRET_KEY") {
    return true;
  }
  return /^[A-Z0-9_]+_SUPABASE_(SERVICE_ROLE|SECRET)_KEY$/.test(key);
}
function getSafeSupabaseEnvKeyNames(env) {
  return Object.entries(env).filter(([key, val]) => key.includes("SUPABASE") && Boolean(val?.trim())).map(([key]) => key).sort();
}
function resolveServerServiceRoleKey(env) {
  const exactCandidates = [
    env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "",
    env.SUPABASE_SECRET_KEY?.trim() ?? ""
  ].filter((val) => Boolean(val) && !isMaskedOrMalformedSupabaseKey(val));
  const firstExact = exactCandidates[0];
  if (firstExact) {
    return firstExact;
  }
  for (const [key, value] of Object.entries(env)) {
    const trimmed = value?.trim() ?? "";
    if (trimmed && isServerSecretKeyName(key) && !isMaskedOrMalformedSupabaseKey(trimmed)) {
      return trimmed;
    }
  }
  return "";
}
function resolvePublicSupabaseFromRecord(env) {
  const prefixedUrlCandidates = Object.entries(env).filter(([key, value]) => isSafePrefixedPublicUrlKey(key) && Boolean(value?.trim())).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value.trim());
  const urlCandidates = [
    env.VITE_SUPABASE_URL?.trim() ?? "",
    env.SUPABASE_URL?.trim() ?? "",
    env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "",
    ...prefixedUrlCandidates
  ].filter((u) => Boolean(u) && !isMaskedOrMalformedSupabaseKey(u));
  const prefixedKeyCandidates = Object.entries(env).filter(([key, value]) => isSafePrefixedPublicAnonKey(key) && Boolean(value?.trim())).sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value.trim());
  const keyCandidates = [
    env.VITE_SUPABASE_ANON_KEY?.trim() ?? "",
    env.SUPABASE_ANON_KEY?.trim() ?? "",
    env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "",
    env.SUPABASE_PUBLISHABLE_KEY?.trim() ?? "",
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "",
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "",
    ...prefixedKeyCandidates
  ].filter(Boolean);
  const supabaseUrl = urlCandidates[0] ?? "";
  const supabaseAnonKey = keyCandidates.find((k) => !isSecretSupabaseKey(k) && !isMaskedOrMalformedSupabaseKey(k)) ?? "";
  const hasMisconfiguredSecretKey = keyCandidates.length > 0 && !supabaseAnonKey && keyCandidates.some((k) => isSecretSupabaseKey(k));
  const hasMaskedKeyPlaceholder = keyCandidates.length > 0 && !supabaseAnonKey && !hasMisconfiguredSecretKey && keyCandidates.some((k) => isMaskedOrMalformedSupabaseKey(k));
  const missingKeys = [];
  if (!supabaseUrl) {
    missingKeys.push("VITE_SUPABASE_URL / SUPABASE_URL");
  }
  if (!supabaseAnonKey && !hasMisconfiguredSecretKey) {
    missingKeys.push("VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY");
  }
  return {
    supabaseUrl,
    supabaseAnonKey,
    hasMisconfiguredSecretKey,
    hasMaskedKeyPlaceholder,
    missingKeys
  };
}

// src/lib/supabase/server.ts
import { createClient } from "@supabase/supabase-js";
function getServerSupabaseConfigStatus() {
  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  return {
    urlConfigured: Boolean(publicCfg.supabaseUrl),
    anonKeyConfigured: Boolean(publicCfg.supabaseAnonKey),
    serviceRoleConfigured: Boolean(resolveServerServiceRoleKey(process.env))
  };
}
function createServerAdminSupabaseClient() {
  if (typeof window !== "undefined") {
    throw new AppError("AUTH_FORBIDDEN", {
      message: "Server Supabase admin client cannot run in browser context."
    });
  }
  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  const url = publicCfg.supabaseUrl;
  const serviceRoleKey = resolveServerServiceRoleKey(process.env);
  if (!url || !serviceRoleKey) {
    const missing = [];
    if (!url) missing.push("SUPABASE_URL / VITE_SUPABASE_URL");
    if (!serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SECRET_KEY");
    const joined = missing.join(", ");
    throw new AppError("CONFIG_MISSING", {
      messages: {
        en: `Missing server Supabase environment variable(s): ${joined}.`,
        km: `\u1781\u17D2\u179C\u17C7 Environment Variable \u1793\u17C5\u179B\u17BE Server: ${joined}\u17D4`
      }
    });
  }
  return createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}
function createServerAnonSupabaseClient(accessToken) {
  if (typeof window !== "undefined") {
    throw new AppError("AUTH_FORBIDDEN");
  }
  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  const url = publicCfg.supabaseUrl;
  const anonKey = publicCfg.supabaseAnonKey;
  if (!url || !anonKey) {
    const missing = [...publicCfg.missingKeys];
    if (publicCfg.hasMisconfiguredSecretKey) {
      missing.push("SUPABASE_ANON_KEY (public anon key, not service_role)");
    } else if (publicCfg.hasMaskedKeyPlaceholder) {
      missing.push("SUPABASE_ANON_KEY (contains masked \u2022\u2022\u2022\u2022 dots instead of real key)");
    }
    const joined = missing.join(", ");
    throw new AppError("CONFIG_MISSING", {
      messages: {
        en: `Missing or invalid Supabase environment variable(s): ${joined}.`,
        km: `\u1781\u17D2\u179C\u17C7 \u17AC\u1781\u17BB\u179F Environment Variable \u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB Supabase: ${joined}\u17D4`
      }
    });
  }
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      flowType: "implicit"
    },
    ...accessToken ? {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      }
    } : {}
  });
}

// src/lib/validation/schemas.ts
import { z } from "zod";
var localeSchema = z.enum(["km", "en"]);
var currencySchema = z.enum(["USD", "KHR"]);
var themeSchema = z.enum(["light", "dark", "system"]);
var bilingualTextSchema = z.object({
  km: z.string().trim().min(1, "Khmer text is required").max(255),
  en: z.string().trim().min(1, "English text is required").max(255)
});
var paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().trim().max(120).optional()
});
var exchangeRateSnapshotSchema = z.object({
  baseCurrency: z.literal("USD"),
  quoteCurrency: z.literal("KHR"),
  rateUsdToKhr: z.number().positive().max(1e6),
  capturedAt: z.string().datetime()
});
var USERNAME_REGEX = /^[a-z0-9._-]{3,32}$/;
var usernameSchema = z.string().trim().toLowerCase().regex(
  USERNAME_REGEX,
  "Username must be 3-32 lowercase characters (letters, numbers, ., _, or -)"
);
var signInSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(128)
});
var bootstrapAdminSchema = z.object({
  username: usernameSchema,
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  password: z.string().min(8).max(128),
  fullNameEn: z.string().trim().min(2).max(120),
  fullNameKm: z.string().trim().max(120).optional().or(z.literal(""))
});
var createUserSchema = z.object({
  username: usernameSchema,
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  password: z.string().min(8).max(128),
  fullNameEn: z.string().trim().min(2).max(120),
  fullNameKm: z.string().trim().max(120).optional().or(z.literal("")),
  phone: z.string().trim().max(32).optional().or(z.literal("")),
  roleId: z.string().uuid()
});
var updateUserSchema = z.object({
  username: usernameSchema.optional(),
  email: z.string().trim().email().max(254).nullable().optional().or(z.literal("")),
  fullNameEn: z.string().trim().min(2).max(120).optional(),
  fullNameKm: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  roleId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
  preferredLocale: localeSchema.optional(),
  preferredTheme: themeSchema.optional()
});
var createRoleSchema = z.object({
  roleKey: z.string().trim().toLowerCase().regex(/^[a-z][a-z0-9_]{2,31}$/, "Role key must be lowercase alphanumeric/underscore"),
  nameEn: z.string().trim().min(2).max(80),
  nameKm: z.string().trim().min(1).max(80),
  descriptionEn: z.string().trim().max(240).optional().or(z.literal("")),
  descriptionKm: z.string().trim().max(240).optional().or(z.literal(""))
});
var updateRolePermissionsSchema = z.object({
  permissionKeys: z.array(z.string().min(1)).max(100)
});
var upsertUserOverrideSchema = z.object({
  permissionKey: z.string().min(1),
  effect: z.enum(["INHERIT", "ALLOW", "DENY"]),
  reason: z.string().trim().max(240).optional()
});
var registerSessionSchema = z.object({
  deviceLabel: z.string().trim().max(120).default("Desktop"),
  browserLabel: z.string().trim().max(120).default("Browser")
});
var changePasswordSchema = z.object({
  newPassword: z.string().min(8).max(128),
  confirmPassword: z.string().min(8).max(128)
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords do not match",
  path: ["confirmPassword"]
});
var adminResetPasswordSchema = changePasswordSchema;
var forgotPasswordRequestSchema = z.object({
  identifier: z.string().trim().min(3).max(254),
  redirectTo: z.string().trim().url().max(500).optional()
});
var userPreferencesSchema = z.object({
  preferredLocale: localeSchema.optional(),
  preferredTheme: themeSchema.optional()
});
var loginFailedAuditSchema = z.object({
  username: z.string().trim().min(1).max(64).optional(),
  email: z.string().trim().min(1).max(254).optional()
}).refine((data) => Boolean(data.username || data.email), {
  message: "Username or email is required"
});
var serverEnvSchema = z.object({
  SUPABASE_URL: z.string().url().optional().or(z.literal("")),
  SUPABASE_ANON_KEY: z.string().optional().or(z.literal("")),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional().or(z.literal("")),
  VITE_DEFAULT_LOCALE: localeSchema.default("km"),
  VITE_DEFAULT_CURRENCY: currencySchema.default("USD"),
  NODE_ENV: z.string().default("development")
});
function parseWithAppError(schema, input) {
  const result = schema.safeParse(input);
  if (!result.success) {
    const fieldErrors = {};
    for (const issue of result.error.issues) {
      const pathKey = issue.path.length > 0 ? issue.path.join(".") : "_root";
      const existing = fieldErrors[pathKey] ?? [];
      existing.push(issue.message);
      fieldErrors[pathKey] = existing;
    }
    throw new AppError("VALIDATION_FAILED", { details: fieldErrors });
  }
  return result.data;
}
var stockConditionSchema = z.enum(["AVAILABLE", "DAMAGED", "LOST"]);
var brandCreateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  descriptionEn: z.string().trim().max(500).optional().or(z.literal("")),
  descriptionKm: z.string().trim().max(500).optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var brandUpdateSchema = brandCreateSchema.partial();
var categoryCreateSchema = z.object({
  code: z.string().trim().min(1).max(32),
  skuPrefix: z.string().trim().min(2).max(12).default("BAG"),
  parentId: z.string().uuid().nullable().optional(),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  isActive: z.boolean().default(true)
});
var categoryUpdateSchema = categoryCreateSchema.partial();
var colorCreateSchema = z.object({
  code: z.string().trim().min(1).max(16),
  nameEn: z.string().trim().min(1).max(80),
  nameKm: z.string().trim().min(1).max(80),
  hexCode: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/).nullable().optional().or(z.literal(""))
});
var sizeCreateSchema = z.object({
  code: z.string().trim().min(1).max(16),
  nameEn: z.string().trim().min(1).max(80),
  nameKm: z.string().trim().min(1).max(80),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0)
});
var skuSettingsUpdateSchema = z.object({
  defaultProductPrefix: z.string().trim().min(2).max(12),
  numericDigitLength: z.coerce.number().int().min(3).max(8),
  variantSeparator: z.string().trim().min(1).max(3)
});
var productCreateSchema = z.object({
  sku: z.string().trim().max(64).optional().or(z.literal("")),
  barcode: z.string().trim().max(48).nullable().optional().or(z.literal("")),
  nameEn: z.string().trim().min(1).max(180),
  nameKm: z.string().trim().min(1).max(180),
  descriptionEn: z.string().trim().max(1e3).optional().or(z.literal("")),
  descriptionKm: z.string().trim().max(1e3).optional().or(z.literal("")),
  categoryId: z.string().uuid(),
  brandId: z.string().uuid().nullable().optional().or(z.literal("")),
  retailPriceUsd: z.coerce.number().min(0).max(1e6),
  retailPriceKhr: z.coerce.number().min(0).max(5e9),
  wholesalePriceUsd: z.coerce.number().min(0).max(1e6),
  wholesalePriceKhr: z.coerce.number().min(0).max(5e9),
  weightKg: z.coerce.number().min(0).max(1e4).nullable().optional(),
  lengthCm: z.coerce.number().min(0).max(1e4).nullable().optional(),
  widthCm: z.coerce.number().min(0).max(1e4).nullable().optional(),
  heightCm: z.coerce.number().min(0).max(1e4).nullable().optional(),
  volumeCm3: z.coerce.number().min(0).max(1e8).nullable().optional(),
  defaultLocationId: z.string().uuid().nullable().optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var productUpdateSchema = productCreateSchema.partial();
var variantCreateSchema = z.object({
  colorId: z.string().uuid(),
  sizeId: z.string().uuid(),
  sku: z.string().trim().max(80).optional().or(z.literal("")),
  imageUrl: z.string().trim().url().max(500).nullable().optional().or(z.literal("")),
  minStockPcs: z.coerce.number().int().min(0).max(1e6).default(0),
  weightKgOverride: z.coerce.number().min(0).max(1e4).nullable().optional(),
  lengthCmOverride: z.coerce.number().min(0).max(1e4).nullable().optional(),
  widthCmOverride: z.coerce.number().min(0).max(1e4).nullable().optional(),
  heightCmOverride: z.coerce.number().min(0).max(1e4).nullable().optional(),
  volumeCm3Override: z.coerce.number().min(0).max(1e8).nullable().optional(),
  locationOverrideId: z.string().uuid().nullable().optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var variantUpdateSchema = variantCreateSchema.partial();
var warehouseLocationSchema = z.object({
  locationCode: z.string().trim().min(2).max(40),
  rack: z.string().trim().min(1).max(20),
  shelf: z.string().trim().min(1).max(20),
  bin: z.string().trim().min(1).max(20),
  maxPcsCapacity: z.coerce.number().int().min(0).max(1e7).nullable().optional(),
  maxVolumeCm3: z.coerce.number().min(0).max(1e9).nullable().optional(),
  maxWeightKg: z.coerce.number().min(0).max(1e6).nullable().optional(),
  isActive: z.boolean().default(true)
});
var barcodeTemplateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  presetCode: z.enum(["40x30", "50x30", "60x40", "CUSTOM"]),
  widthMm: z.coerce.number().min(20).max(200),
  heightMm: z.coerce.number().min(15).max(200),
  columns: z.coerce.number().int().min(1).max(6).default(1),
  columnGapMm: z.coerce.number().min(0).max(30).default(2),
  marginTopMm: z.coerce.number().min(0).max(30).default(2),
  marginRightMm: z.coerce.number().min(0).max(30).default(2),
  marginBottomMm: z.coerce.number().min(0).max(30).default(2),
  marginLeftMm: z.coerce.number().min(0).max(30).default(2),
  paddingMm: z.coerce.number().min(0).max(20).default(1.5),
  fontSizePt: z.coerce.number().min(5).max(24).default(8.5),
  textPosition: z.enum(["TOP", "BOTTOM", "BOTH"]).default("BOTTOM"),
  textAlign: z.enum(["left", "center", "right"]).default("center"),
  showName: z.boolean().default(true),
  showSku: z.boolean().default(true),
  showPrice: z.boolean().default(true),
  isDefault: z.boolean().default(false)
});
var varianceReasonSchema = z.object({
  code: z.string().trim().min(2).max(40),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  category: z.enum(["OPENING", "SHORTAGE", "SURPLUS", "DAMAGE", "LOSS", "RECOVERY"]),
  financialTreatment: z.enum(["EXPENSE_LOSS", "INVENTORY_ADJUSTMENT", "NO_FINANCIAL_POSTING"]),
  requiresEvidence: z.boolean().default(false),
  isActive: z.boolean().default(true)
});
var stockAdjustmentCreateSchema = z.object({
  adjustmentKind: z.enum(["OPENING_STOCK", "MANUAL_ADJUSTMENT"]),
  reasonId: z.string().uuid(),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  autoSubmit: z.boolean().default(true),
  items: z.array(
    z.object({
      variantId: z.string().uuid(),
      locationId: z.string().uuid(),
      stockCondition: stockConditionSchema.default("AVAILABLE"),
      quantityDeltaPcs: z.coerce.number().int().refine((n) => n !== 0, "Delta cannot be 0"),
      unitCostUsd: z.coerce.number().min(0).max(1e6).default(0)
    })
  ).min(1).max(200)
});
var stockCountCreateSchema = z.object({
  titleEn: z.string().trim().min(2).max(160),
  titleKm: z.string().trim().min(1).max(160),
  scopeType: z.enum(["FULL", "PARTIAL", "VARIANT", "CATEGORY", "LOCATION", "SCHEDULED"]),
  concurrencyMode: z.enum(["BLOCK_OPERATIONS", "TRACK_MOVEMENTS", "FREEZE_SNAPSHOT"]),
  isBlind: z.boolean().default(true),
  scheduledAt: z.string().datetime().nullable().optional(),
  categoryId: z.string().uuid().nullable().optional(),
  locationId: z.string().uuid().nullable().optional(),
  variantIds: z.array(z.string().uuid()).max(200).optional(),
  notes: z.string().trim().max(500).optional().or(z.literal(""))
});
var stockCountRecordSchema = z.object({
  items: z.array(
    z.object({
      itemId: z.string().uuid(),
      countedPcs: z.coerce.number().int().min(0).max(1e7),
      isRecount: z.boolean().default(false),
      varianceReasonId: z.string().uuid().nullable().optional(),
      notes: z.string().trim().max(300).optional().or(z.literal(""))
    })
  ).min(1)
});
var damagedLostCreateSchema = z.object({
  recordType: z.enum(["DAMAGED", "LOST"]),
  variantId: z.string().uuid(),
  locationId: z.string().uuid(),
  quantityPcs: z.coerce.number().int().min(1).max(1e6),
  reasonId: z.string().uuid(),
  inspectionNotes: z.string().trim().max(500).optional().or(z.literal(""))
});
var repairRequestCreateSchema = z.object({
  quantityPcs: z.coerce.number().int().min(1).max(1e6),
  estimatedRepairCostUsd: z.coerce.number().min(0).max(1e6).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal(""))
});
var repairCompleteSchema = z.object({
  outcome: z.enum(["PASSED_INSPECTION", "FAILED_REPAIR"]),
  actualRepairCostUsd: z.coerce.number().min(0).max(1e6).default(0),
  inspectionNotes: z.string().trim().max(500).optional().or(z.literal(""))
});
var lostRecoveryCreateSchema = z.object({
  quantityPcs: z.coerce.number().int().min(1).max(1e6),
  notes: z.string().trim().max(500).optional().or(z.literal(""))
});
var supplierCreateSchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().min(1).max(160),
  contactName: z.string().trim().max(120).optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  email: z.string().trim().email().max(160).optional().or(z.literal("")),
  addressEn: z.string().trim().max(300).optional().or(z.literal("")),
  addressKm: z.string().trim().max(300).optional().or(z.literal("")),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var supplierUpdateSchema = supplierCreateSchema.partial();
var purchaseBudgetCreateSchema = z.object({
  nameEn: z.string().trim().min(2).max(160),
  nameKm: z.string().trim().min(1).max(160),
  periodType: z.enum(["MONTHLY", "QUARTERLY", "ANNUAL"]),
  periodYear: z.coerce.number().int().min(2024).max(2100),
  periodNumber: z.coerce.number().int().min(1).max(12),
  categoryId: z.string().uuid().nullable().optional().or(z.literal("")),
  totalBudgetUsd: z.coerce.number().positive().max(1e8),
  isActive: z.boolean().default(true)
});
var purchaseBudgetUpdateSchema = z.object({
  nameEn: z.string().trim().min(2).max(160).optional(),
  nameKm: z.string().trim().min(1).max(160).optional(),
  totalBudgetUsd: z.coerce.number().positive().max(1e8).optional(),
  isActive: z.boolean().optional()
});
var poItemInputSchema = z.object({
  variantId: z.string().uuid(),
  orderedQtyPcs: z.coerce.number().int().min(1).max(1e6),
  unitCost: z.coerce.number().min(0).max(5e9),
  notes: z.string().trim().max(300).optional().or(z.literal(""))
});
var purchaseOrderCreateSchema = z.object({
  supplierId: z.string().uuid(),
  assignedBuyerId: z.string().uuid().nullable().optional().or(z.literal("")),
  budgetId: z.string().uuid().nullable().optional().or(z.literal("")),
  currencyCode: currencySchema.default("USD"),
  expectedDeliveryDate: z.string().trim().max(32).nullable().optional().or(z.literal("")),
  notes: z.string().trim().max(800).optional().or(z.literal("")),
  attachmentUrl: z.string().trim().max(500).optional().or(z.literal("")),
  submitImmediately: z.boolean().default(false),
  items: z.array(poItemInputSchema).min(1).max(200)
});
var purchaseOrderNonFinancialUpdateSchema = z.object({
  assignedBuyerId: z.string().uuid().nullable().optional().or(z.literal("")),
  expectedDeliveryDate: z.string().trim().max(32).nullable().optional().or(z.literal("")),
  notes: z.string().trim().max(800).optional().or(z.literal("")),
  attachmentUrl: z.string().trim().max(500).optional().or(z.literal(""))
});
var purchaseOrderDraftUpdateSchema = purchaseOrderNonFinancialUpdateSchema.extend({
  supplierId: z.string().uuid().optional(),
  budgetId: z.string().uuid().nullable().optional().or(z.literal("")),
  currencyCode: currencySchema.optional(),
  items: z.array(poItemInputSchema).min(1).max(200).optional()
});
var poRevisionCreateSchema = z.object({
  reason: z.string().trim().min(2).max(500),
  items: z.array(poItemInputSchema).min(1).max(200)
});
var poDecisionSchema = z.object({
  reason: z.string().trim().max(500).optional().or(z.literal(""))
});
var costVarianceRuleCreateSchema = z.object({
  nameEn: z.string().trim().min(2).max(120),
  nameKm: z.string().trim().min(1).max(120),
  scopeType: z.enum(["DEFAULT", "SUPPLIER", "CATEGORY", "PRODUCT"]),
  supplierId: z.string().uuid().nullable().optional().or(z.literal("")),
  categoryId: z.string().uuid().nullable().optional().or(z.literal("")),
  productId: z.string().uuid().nullable().optional().or(z.literal("")),
  pctThreshold: z.coerce.number().min(0).max(1e3),
  fixedUsdThreshold: z.coerce.number().min(0).max(1e6),
  priority: z.coerce.number().int().min(1).max(9999).default(100),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true)
});
var shippingProviderCreateSchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  email: z.string().trim().email().max(160).optional().or(z.literal("")),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var purchaseShipmentCreateSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  shippingProviderId: z.string().uuid(),
  trackingNumber: z.string().trim().max(100).optional().or(z.literal("")),
  expectedArrivalDate: z.string().trim().max(32).nullable().optional().or(z.literal("")),
  deliveryStatus: z.enum(["PENDING", "IN_TRANSIT", "ARRIVED", "DELIVERED", "CANCELLED"]).default("PENDING"),
  currencyCode: currencySchema.default("USD"),
  totalCharge: z.coerce.number().min(0).max(5e9),
  responsibility: z.enum(["SHOP", "SUPPLIER", "SHARED"]).default("SHOP"),
  shopSharePct: z.coerce.number().min(0).max(100).optional(),
  shopShareUsd: z.coerce.number().min(0).max(1e6).optional(),
  allocationMethod: z.enum(["BY_QTY", "BY_VALUE", "BY_WEIGHT"]).default("BY_QTY"),
  notes: z.string().trim().max(500).optional().or(z.literal(""))
});
var shipmentStatusUpdateSchema = z.object({
  deliveryStatus: z.enum(["PENDING", "IN_TRANSIT", "ARRIVED", "DELIVERED", "CANCELLED"]),
  trackingNumber: z.string().trim().max(100).optional().or(z.literal("")),
  expectedArrivalDate: z.string().trim().max(32).nullable().optional().or(z.literal(""))
});
var shippingPaymentCreateSchema = z.object({
  currencyCode: currencySchema.default("USD"),
  amount: z.coerce.number().positive().max(5e9),
  paymentMethod: z.string().trim().min(2).max(40).default("CASH"),
  referenceNo: z.string().trim().max(100).optional().or(z.literal("")),
  notes: z.string().trim().max(400).optional().or(z.literal(""))
});
var additionalChargeCreateSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  chargeType: z.enum(["PACKAGING", "LOADING", "UNLOADING", "HANDLING", "OTHER"]),
  description: z.string().trim().min(2).max(240),
  currencyCode: currencySchema.default("USD"),
  amount: z.coerce.number().positive().max(5e9),
  includeInInventoryCost: z.boolean().default(true),
  allocationMethod: z.enum(["BY_QTY", "BY_VALUE", "BY_WEIGHT"]).default("BY_QTY")
});
var purchaseReceiptCreateSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  shipmentIds: z.array(z.string().uuid()).max(20).default([]),
  additionalChargeIds: z.array(z.string().uuid()).max(50).default([]),
  items: z.array(
    z.object({
      purchaseOrderItemId: z.string().uuid(),
      locationId: z.string().uuid(),
      receivedQtyPcs: z.coerce.number().int().min(1).max(1e6),
      receivedUnitCostUsd: z.coerce.number().min(0).max(1e6)
    })
  ).min(1).max(200)
});
var postCostAdjustmentCreateSchema = z.object({
  receiptItemId: z.string().uuid(),
  newUnitCostUsd: z.coerce.number().min(0).max(1e6),
  reason: z.string().trim().min(2).max(500)
});
var purchaseReturnCreateSchema = z.object({
  receiptId: z.string().uuid(),
  reason: z.string().trim().min(2).max(500),
  items: z.array(
    z.object({
      receiptItemId: z.string().uuid(),
      locationId: z.string().uuid().optional(),
      stockCondition: z.enum(["AVAILABLE", "DAMAGED"]).default("AVAILABLE"),
      quantityPcs: z.coerce.number().int().min(1).max(1e6),
      refundUsd: z.coerce.number().min(0).max(1e6).default(0),
      payableReductionUsd: z.coerce.number().min(0).max(1e6)
    })
  ).min(1).max(200)
});
var customerCreateSchema = z.object({
  customerCode: z.string().trim().min(2).max(32),
  customerType: z.enum(["RETAIL", "WHOLESALE"]).default("RETAIL"),
  nameEn: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().min(1).max(160),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  email: z.string().trim().email().max(160).optional().or(z.literal("")),
  addressEn: z.string().trim().max(300).optional().or(z.literal("")),
  addressKm: z.string().trim().max(300).optional().or(z.literal("")),
  creditLimitUsd: z.coerce.number().min(0).max(1e7).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var customerUpdateSchema = customerCreateSchema.partial();
var roleDiscountLimitUpsertSchema = z.object({
  roleId: z.string().uuid(),
  maxDiscountPct: z.coerce.number().min(0).max(100),
  maxDiscountUsd: z.coerce.number().min(0).max(1e6),
  allowWholesalePrice: z.boolean(),
  allowCreditSale: z.boolean()
});
var voidThresholdUpsertSchema = z.object({
  transactionType: z.enum(["SALE_VOID", "SALES_RETURN"]).default("SALE_VOID"),
  roleId: z.string().uuid().nullable().optional().or(z.literal("")),
  autoApproveMaxUsd: z.coerce.number().min(0).max(1e6),
  requiresAdminAboveUsd: z.coerce.number().min(0).max(1e6),
  isActive: z.boolean().default(true)
});
var posPreferencesUpdateSchema = z.object({
  layoutMode: z.enum(["GRID", "LIST"]),
  cartPosition: z.enum(["RIGHT", "LEFT"]),
  defaultPriceType: z.enum(["RETAIL", "WHOLESALE"]),
  quickActions: z.array(z.string().trim().min(1).max(60)).max(12)
});
var cashRegisterCreateSchema = z.object({
  code: z.string().trim().min(2).max(32),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120)
});
var cashSessionOpenSchema = z.object({
  registerId: z.string().uuid(),
  openingUsd: z.coerce.number().min(0).max(1e7).default(0),
  openingKhr: z.coerce.number().min(0).max(5e10).default(0)
});
var cashSessionCloseSchema = z.object({
  actualUsd: z.coerce.number().min(0).max(1e7),
  actualKhr: z.coerce.number().min(0).max(5e10),
  closingNotes: z.string().trim().max(500).optional().or(z.literal(""))
});
var cashSessionReviewSchema = z.object({
  reviewNotes: z.string().trim().max(500).optional().or(z.literal(""))
});
var posHeldCartCreateSchema = z.object({
  cartLabel: z.string().trim().min(1).max(100),
  customerId: z.string().uuid().nullable().optional().or(z.literal("")),
  priceType: z.enum(["RETAIL", "WHOLESALE"]).default("RETAIL"),
  currencyCode: currencySchema.default("USD"),
  discountType: z.enum(["NONE", "PERCENTAGE", "FIXED_AMOUNT"]).default("NONE"),
  discountValue: z.coerce.number().min(0).max(1e7).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  items: z.array(
    z.object({
      variantId: z.string().uuid(),
      quantityPcs: z.coerce.number().int().min(1).max(1e5),
      locationId: z.string().uuid().optional().or(z.literal(""))
    })
  ).min(1).max(200)
});
var posCheckoutSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal("")),
  customerId: z.string().uuid().nullable().optional().or(z.literal("")),
  priceType: z.enum(["RETAIL", "WHOLESALE"]).default("RETAIL"),
  currencyCode: currencySchema.default("USD"),
  discountType: z.enum(["NONE", "PERCENTAGE", "FIXED_AMOUNT"]).default("NONE"),
  discountValue: z.coerce.number().min(0).max(1e7).default(0),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  items: z.array(
    z.object({
      variantId: z.string().uuid(),
      locationId: z.string().uuid().nullable().optional().or(z.literal("")),
      quantityPcs: z.coerce.number().int().min(1).max(1e5)
    })
  ).min(1).max(200),
  payments: z.array(
    z.object({
      paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "ABA", "CARD"]).default("CASH"),
      currencyCode: currencySchema.default("USD"),
      amountOriginal: z.coerce.number().positive().max(5e10),
      referenceNo: z.string().trim().max(100).optional().or(z.literal("")),
      notes: z.string().trim().max(300).optional().or(z.literal(""))
    })
  ).max(10).default([])
});
var saleNonFinancialUpdateSchema = z.object({
  customerId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  customerPhone: z.string().trim().max(40).optional().or(z.literal("")),
  customerAddress: z.string().trim().max(300).optional().or(z.literal(""))
});
var salesReturnCreateSchema = z.object({
  saleId: z.string().uuid(),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal("")),
  reason: z.string().trim().min(2).max(500),
  items: z.array(
    z.object({
      saleItemId: z.string().uuid(),
      stockCondition: z.enum(["AVAILABLE", "DAMAGED"]).default("AVAILABLE"),
      quantityPcs: z.coerce.number().int().min(1).max(1e5),
      refundUsd: z.coerce.number().min(0).max(1e6).default(0),
      debtReductionUsd: z.coerce.number().min(0).max(1e6).default(0)
    })
  ).min(1).max(200)
});
var saleVoidCreateSchema = z.object({
  reason: z.string().trim().min(2).max(500)
});
var saleVoidDecisionSchema = z.object({
  reason: z.string().trim().max(500).optional().or(z.literal(""))
});
var paymentMethodCreateSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/),
  methodType: z.enum(["CASH", "BANK_TRANSFER", "MOBILE_BANKING", "CARD", "OTHER"]),
  nameEn: z.string().trim().min(1).max(120),
  nameKm: z.string().trim().min(1).max(120),
  ledgerAccountCode: z.string().trim().min(3).max(20).default("1020"),
  affectsCashSession: z.boolean().default(false),
  supportsUsd: z.boolean().default(true),
  supportsKhr: z.boolean().default(true),
  isActive: z.boolean().default(true)
});
var paymentMethodUpdateSchema = paymentMethodCreateSchema.partial();
var unifiedPaymentCreateSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120),
  paymentScope: z.enum(["CUSTOMER_RECEIPT", "SUPPLIER_PAYABLE", "EXPENSE_PAYMENT", "SHIPPING_PAYMENT"]),
  customerId: z.string().uuid().nullable().optional().or(z.literal("")),
  supplierId: z.string().uuid().nullable().optional().or(z.literal("")),
  cashSessionId: z.string().uuid().nullable().optional().or(z.literal("")),
  paymentDate: z.string().trim().min(8).max(32).optional(),
  currencyCode: currencySchema.default("USD"),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  tenders: z.array(
    z.object({
      paymentMethodId: z.string().uuid(),
      currencyCode: currencySchema.default("USD"),
      amountOriginal: z.coerce.number().positive().max(5e10),
      referenceNo: z.string().trim().max(100).optional().or(z.literal("")),
      notes: z.string().trim().max(300).optional().or(z.literal(""))
    })
  ).min(1).max(10),
  allocations: z.array(
    z.object({
      saleId: z.string().uuid().nullable().optional(),
      purchaseReceiptId: z.string().uuid().nullable().optional(),
      expenseId: z.string().uuid().nullable().optional(),
      shipmentId: z.string().uuid().nullable().optional(),
      allocatedUsd: z.coerce.number().positive().max(1e7)
    })
  ).min(1).max(100)
});
var paymentReverseSchema = z.object({
  reason: z.string().trim().min(2).max(500)
});
var expenseCategoryCreateSchema = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Z0-9_]+$/),
  nameEn: z.string().trim().min(1).max(140),
  nameKm: z.string().trim().min(1).max(140),
  ledgerAccountCode: z.string().trim().min(3).max(20).default("6190"),
  description: z.string().trim().max(400).optional().or(z.literal("")),
  isActive: z.boolean().default(true)
});
var expenseCreateSchema = z.object({
  categoryId: z.string().uuid(),
  titleEn: z.string().trim().min(2).max(180),
  titleKm: z.string().trim().min(1).max(180),
  expenseDate: z.string().trim().min(8).max(32),
  vendorName: z.string().trim().max(140).optional().or(z.literal("")),
  currencyCode: currencySchema.default("USD"),
  amountOriginal: z.coerce.number().positive().max(5e10),
  evidenceUrl: z.string().trim().max(500).optional().or(z.literal("")),
  notes: z.string().trim().max(600).optional().or(z.literal("")),
  submitImmediately: z.boolean().default(true)
});
var expenseRejectSchema = z.object({
  reason: z.string().trim().min(2).max(500)
});
var ledgerAccountCreateSchema = z.object({
  code: z.string().trim().min(3).max(20),
  nameEn: z.string().trim().min(2).max(140),
  nameKm: z.string().trim().min(1).max(140),
  accountType: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "COGS", "EXPENSE"]),
  normalBalance: z.enum(["DEBIT", "CREDIT"]),
  description: z.string().trim().max(300).optional().or(z.literal(""))
});
var financialPeriodStatusSchema = z.object({
  status: z.enum(["OPEN", "CLOSED"]),
  notes: z.string().trim().max(400).optional().or(z.literal(""))
});
var manualJournalCreateSchema = z.object({
  entryDate: z.string().trim().min(8).max(32),
  referenceNumber: z.string().trim().max(80).optional().or(z.literal("")),
  description: z.string().trim().min(2).max(400),
  originalCurrency: currencySchema.default("USD"),
  lines: z.array(
    z.object({
      accountCode: z.string().trim().min(3).max(20),
      debitUsd: z.coerce.number().min(0).max(1e8).default(0),
      creditUsd: z.coerce.number().min(0).max(1e8).default(0),
      memo: z.string().trim().max(240).optional().or(z.literal(""))
    })
  ).min(2).max(50)
});
var dashboardWidgetSchema = z.object({
  id: z.enum([
    "kpi_sales",
    "kpi_profit",
    "kpi_receivables_payables",
    "analytics_by_period",
    "analytics_by_product",
    "analytics_by_staff"
  ]),
  visible: z.boolean(),
  order: z.coerce.number().int().min(0).max(20),
  cols: z.union([z.literal(1), z.literal(2), z.literal(3)])
});
var dashboardLayoutSaveSchema = z.object({
  scopeType: z.enum(["USER", "ROLE", "GLOBAL"]).default("USER"),
  roleId: z.string().uuid().nullable().optional(),
  userId: z.string().uuid().nullable().optional(),
  widgets: z.array(dashboardWidgetSchema).min(1).max(12)
});
var notificationUpdateSchema = z.object({
  isRead: z.boolean().optional(),
  isArchived: z.boolean().optional(),
  softDelete: z.boolean().optional()
});
var notificationActionSchema = z.object({
  decision: z.enum(["APPROVE", "REJECT"]),
  reason: z.string().trim().max(500).optional().or(z.literal(""))
});
var notificationPreferencesSchema = z.object({
  inAppEnabled: z.boolean(),
  emailEnabled: z.boolean(),
  enabledTypes: z.array(
    z.enum([
      "LOW_STOCK",
      "OUT_OF_STOCK",
      "PURCHASE",
      "STOCK_ADJUSTMENT",
      "PENDING_EXPENSE_APPROVAL",
      "SALES",
      "CUSTOMER_DEBT",
      "SUPPLIER_PAYMENT",
      "BACKUP_SUCCESS",
      "BACKUP_FAILURE"
    ])
  ).max(20),
  minPriority: z.enum(["LOW", "NORMAL", "HIGH", "CRITICAL"])
});
var savedSearchFilterCreateSchema = z.object({
  filterName: z.string().trim().min(2).max(80),
  queryText: z.string().trim().max(200).default(""),
  entityScope: z.enum(["ALL", "PRODUCTS", "CUSTOMERS", "SUPPLIERS", "SALES", "PURCHASES", "DOCUMENTS"]).default("ALL"),
  filters: z.record(z.string(), z.unknown()).default({})
});
var storageSettingsUpdateSchema = z.object({
  allowedMimeTypes: z.array(z.string().trim().min(3).max(100)).min(1).max(20),
  maxFileSizeBytes: z.coerce.number().int().min(102400).max(52428800),
  uploadPermission: z.string().trim().min(3).max(60),
  viewPermission: z.string().trim().min(3).max(60),
  downloadPermission: z.string().trim().min(3).max(60),
  signedUrlTtlSeconds: z.coerce.number().int().min(60).max(3600)
});
var fileUploadPayloadSchema = z.object({
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(100),
  base64Content: z.string().trim().min(4).max(75e6),
  entityType: z.enum(["PRODUCT", "VARIANT", "PURCHASE", "EXPENSE", "EVIDENCE", "TRANSACTION", "LOGO"]),
  entityId: z.string().uuid().nullable().optional().or(z.literal("")),
  notes: z.string().trim().max(400).optional().or(z.literal(""))
});
var fileSignedUploadUrlSchema = z.object({
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(100),
  sizeBytes: z.coerce.number().int().min(1).max(52428800),
  entityType: z.enum(["PRODUCT", "VARIANT", "PURCHASE", "EXPENSE", "EVIDENCE", "TRANSACTION", "LOGO"]),
  entityId: z.string().uuid().nullable().optional().or(z.literal("")),
  notes: z.string().trim().max(400).optional().or(z.literal(""))
});
var fileConfirmUploadSchema = z.object({
  storagePath: z.string().trim().min(5).max(400),
  originalFilename: z.string().trim().min(1).max(200),
  mimeType: z.string().trim().min(3).max(100),
  entityType: z.enum(["PRODUCT", "VARIANT", "PURCHASE", "EXPENSE", "EVIDENCE", "TRANSACTION", "LOGO"]),
  entityId: z.string().uuid().nullable().optional().or(z.literal("")),
  notes: z.string().trim().max(400).optional().or(z.literal(""))
});
var systemSettingsUpdateSchema = z.object({
  storeNameEn: z.string().trim().min(1).max(160),
  storeNameKm: z.string().trim().min(1).max(160),
  storePhone: z.string().trim().max(40).nullable().optional().or(z.literal("")),
  storeEmail: z.string().trim().email().max(160).nullable().optional().or(z.literal("")),
  storeAddressEn: z.string().trim().max(300).nullable().optional().or(z.literal("")),
  storeAddressKm: z.string().trim().max(300).nullable().optional().or(z.literal("")),
  logoFileId: z.string().uuid().nullable().optional().or(z.literal("")),
  defaultLocale: localeSchema,
  defaultCurrency: currencySchema,
  exchangeRateUsdToKhr: z.coerce.number().positive().max(1e5),
  defaultTheme: themeSchema,
  brandPrimaryHex: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/),
  receiptPaperWidthMm: z.union([z.literal(58), z.literal(80)]).default(80),
  receiptHeaderEn: z.string().trim().max(300).nullable().optional().or(z.literal("")),
  receiptHeaderKm: z.string().trim().max(300).nullable().optional().or(z.literal("")),
  receiptFooterEn: z.string().trim().max(300).nullable().optional().or(z.literal("")),
  receiptFooterKm: z.string().trim().max(300).nullable().optional().or(z.literal("")),
  receiptShowLogo: z.boolean().default(true),
  receiptShowCustomer: z.boolean().default(true),
  receiptShowSeller: z.boolean().default(true),
  receiptDefaultLocale: localeSchema.default("km")
});
var documentSequenceUpdateSchema = z.object({
  prefix: z.string().trim().min(1).max(16).regex(/^[A-Z0-9-]+$/),
  startingNumber: z.coerce.number().int().min(1).max(9999999),
  digitLength: z.coerce.number().int().min(3).max(10),
  annualReset: z.boolean()
});
var backupCreateSchema = z.object({
  backupScope: z.enum(["DATABASE", "STORAGE"]),
  triggerType: z.enum(["MANUAL", "SCHEDULED"]).default("MANUAL")
});
var backupScheduleUpdateSchema = z.object({
  autoEnabled: z.boolean(),
  frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY"]),
  retentionDays: z.coerce.number().int().min(7).max(365),
  includeStorageManifest: z.boolean()
});
var backupRestoreSchema = z.object({
  confirmRestore: z.literal(true)
});

// src/modules/admin/routes.ts
import crypto2 from "node:crypto";
import { Router } from "express";

// src/lib/utils/reconciliation.ts
var MONEY_EPSILON = 0.02;
function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
function evaluateJournalReconciliation(entries) {
  let postedEntries = 0;
  let totalDebitUsd = 0;
  let totalCreditUsd = 0;
  const unbalancedEntryIds = [];
  const unbalancedEntryNumbers = [];
  const emptyPostedEntryNumbers = [];
  for (const entry of entries) {
    if (entry.status !== "POSTED") continue;
    postedEntries += 1;
    if (!entry.lines || entry.lines.length === 0) {
      emptyPostedEntryNumbers.push(entry.entryNumber);
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
      continue;
    }
    let entryDebit = 0;
    let entryCredit = 0;
    for (const line of entry.lines) {
      entryDebit += Number(line.debitUsd || 0);
      entryCredit += Number(line.creditUsd || 0);
    }
    totalDebitUsd += entryDebit;
    totalCreditUsd += entryCredit;
    if (Math.abs(round2(entryDebit) - round2(entryCredit)) > MONEY_EPSILON) {
      unbalancedEntryIds.push(entry.id);
      unbalancedEntryNumbers.push(entry.entryNumber);
    }
  }
  const roundedDebit = round2(totalDebitUsd);
  const roundedCredit = round2(totalCreditUsd);
  const varianceUsd = round2(roundedDebit - roundedCredit);
  return {
    checkedEntries: entries.length,
    postedEntries,
    unbalancedEntryIds,
    unbalancedEntryNumbers,
    emptyPostedEntryNumbers,
    totalDebitUsd: roundedDebit,
    totalCreditUsd: roundedCredit,
    varianceUsd,
    balanced: unbalancedEntryIds.length === 0 && emptyPostedEntryNumbers.length === 0 && Math.abs(varianceUsd) <= MONEY_EPSILON
  };
}
function evaluateInventoryReconciliation(balances, movements) {
  let negativeBalanceCount = 0;
  let totalAvailablePcs = 0;
  let totalDamagedPcs = 0;
  const balanceByKey = /* @__PURE__ */ new Map();
  for (const b of balances) {
    const qty = Number(b.quantityPcs || 0);
    if (qty < 0) negativeBalanceCount += 1;
    if (b.stockCondition === "DAMAGED") {
      totalDamagedPcs += qty;
    } else {
      totalAvailablePcs += qty;
    }
    const key = `${b.variantId}::${b.locationId}::${b.stockCondition}`;
    balanceByKey.set(key, (balanceByKey.get(key) ?? 0) + qty);
  }
  let movementMismatchCount = 0;
  const movementList = movements ?? [];
  if (movementList.length > 0) {
    const ledgerByKey = /* @__PURE__ */ new Map();
    for (const m of movementList) {
      const key = `${m.variantId}::${m.locationId}::${m.stockCondition}`;
      ledgerByKey.set(key, (ledgerByKey.get(key) ?? 0) + Number(m.quantityDeltaPcs || 0));
    }
    const allKeys = /* @__PURE__ */ new Set([...balanceByKey.keys(), ...ledgerByKey.keys()]);
    for (const key of allKeys) {
      const bal = balanceByKey.get(key) ?? 0;
      const led = ledgerByKey.get(key) ?? 0;
      if (bal !== led) {
        movementMismatchCount += 1;
      }
    }
  }
  return {
    balanceRows: balances.length,
    movementRows: movementList.length,
    negativeBalanceCount,
    totalAvailablePcs,
    totalDamagedPcs,
    movementMismatchCount,
    healthy: negativeBalanceCount === 0 && movementMismatchCount === 0
  };
}
function evaluateSalesArApReconciliation(sales, customers, suppliers) {
  const invalidSaleInvoices = [];
  let totalSalesUsd = 0;
  let totalPaidUsd = 0;
  let totalSaleOutstandingUsd = 0;
  for (const s of sales) {
    if (s.status === "VOIDED") continue;
    const total = Number(s.totalUsd || 0);
    const paid = Number(s.paidUsd || 0);
    const outstanding = Number(s.outstandingUsd || 0);
    totalSalesUsd += total;
    totalPaidUsd += paid;
    totalSaleOutstandingUsd += outstanding;
    if (total < -MONEY_EPSILON || paid < -MONEY_EPSILON || outstanding < -MONEY_EPSILON || paid + outstanding > total + MONEY_EPSILON) {
      invalidSaleInvoices.push(s.invoiceNumber);
    }
  }
  let negativeCustomerBalanceCount = 0;
  let totalCustomerReceivableUsd = 0;
  for (const c of customers) {
    const bal = Number(c.balanceUsd || 0);
    if (bal < -MONEY_EPSILON) negativeCustomerBalanceCount += 1;
    totalCustomerReceivableUsd += bal;
  }
  let negativeSupplierBalanceCount = 0;
  let totalSupplierPayableUsd = 0;
  for (const sup of suppliers) {
    const bal = Number(sup.balanceUsd || 0);
    if (bal < -MONEY_EPSILON) negativeSupplierBalanceCount += 1;
    totalSupplierPayableUsd += bal;
  }
  return {
    checkedSales: sales.length,
    invalidSaleInvoices,
    totalSalesUsd: round2(totalSalesUsd),
    totalPaidUsd: round2(totalPaidUsd),
    totalSaleOutstandingUsd: round2(totalSaleOutstandingUsd),
    customerCount: customers.length,
    negativeCustomerBalanceCount,
    totalCustomerReceivableUsd: round2(totalCustomerReceivableUsd),
    supplierCount: suppliers.length,
    negativeSupplierBalanceCount,
    totalSupplierPayableUsd: round2(totalSupplierPayableUsd),
    healthy: invalidSaleInvoices.length === 0 && negativeCustomerBalanceCount === 0 && negativeSupplierBalanceCount === 0
  };
}
function evaluateDeploymentReadiness(input) {
  const allSchemasReady = input.supabase.schemaReady && input.supabase.phase3SchemaReady && input.supabase.phase4SchemaReady && input.supabase.phase5SchemaReady && input.supabase.phase6SchemaReady && input.supabase.phase7SchemaReady;
  const checks = [
    {
      key: "env_split",
      labelEn: "Supabase Browser & Server Secrets Isolated",
      labelKm: "\u1780\u17B6\u179A\u1794\u17C6\u1794\u17C2\u1780 Supabase Browser & Server Secrets",
      passed: input.supabase.browserConfigured && input.supabase.serverConfigured && input.supabase.serviceRoleConfigured,
      detail: input.supabase.serviceRoleConfigured && input.supabase.browserConfigured ? "Browser uses VITE_SUPABASE_ANON_KEY; Service Role stays server-only." : "Missing required Supabase environment variables."
    },
    {
      key: "supabase_connected",
      labelEn: "Live Supabase Connectivity & Core Seed",
      labelKm: "\u1780\u17B6\u179A\u178F\u1797\u17D2\u1787\u17B6\u1794\u17CB Supabase \u1793\u17B7\u1784\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799\u1785\u17B6\u1794\u17CB\u1795\u17D2\u178F\u17BE\u1798",
      passed: input.supabase.connected && input.supabase.seeded,
      detail: input.supabase.connected ? input.supabase.seeded ? "Connected and core RBAC roles seeded." : "Connected, but core roles seed incomplete." : "Supabase connection unavailable."
    },
    {
      key: "schema_phases",
      labelEn: "Phase 1\u20137 Database Schemas Applied",
      labelKm: "Schema \u1798\u17BC\u179B\u178A\u17D2\u178B\u17B6\u1793\u1791\u17B7\u1793\u17D2\u1793\u1793\u17D0\u1799 Phase 1\u20137 \u1791\u17B6\u17C6\u1784\u17A2\u179F\u17CB",
      passed: allSchemasReady,
      detail: allSchemasReady ? "All Phase 1 through Phase 7 tables verified." : "One or more phase migrations have not been applied yet."
    },
    {
      key: "document_sequences",
      labelEn: "8 Document Numbering Sequences Initialized",
      labelKm: "\u179B\u17C6\u178A\u17B6\u1794\u17CB\u179B\u17C1\u1781\u17AF\u1780\u179F\u17B6\u179A\u1791\u17B6\u17C6\u1784 \u17E8 \u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1780\u17C6\u178E\u178F\u17CB",
      passed: input.documentSequenceCount >= 8,
      detail: `${input.documentSequenceCount} / 8 document sequences active.`
    },
    {
      key: "private_storage",
      labelEn: "Private File Storage Policy Configured",
      labelKm: "\u1782\u17C4\u179B\u1780\u17B6\u179A\u178E\u17CD\u1795\u17D2\u1791\u17BB\u1780\u17AF\u1780\u179F\u17B6\u179A\u17AF\u1780\u1787\u1793\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1780\u17C6\u178E\u178F\u17CB",
      passed: input.storagePolicyConfigured,
      detail: input.storagePolicyConfigured ? "Private bucket & MIME/size policy configured." : "Run supabase/seed_phase7.sql to seed file_storage_settings."
    },
    {
      key: "dashboard_default",
      labelEn: "Global Default Dashboard Layout Seeded",
      labelKm: "\u1791\u1798\u17D2\u179A\u1784\u17CB Dashboard \u179B\u17C6\u1793\u17B6\u17C6\u178A\u17BE\u1798\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u179A\u17C0\u1794\u1785\u17C6",
      passed: input.defaultDashboardConfigured,
      detail: input.defaultDashboardConfigured ? "Global dashboard widget layout is active." : "Run supabase/seed_phase7.sql to seed default dashboard layout."
    }
  ];
  const passedCount = checks.filter((c) => c.passed).length;
  return {
    ready: passedCount === checks.length,
    passedCount,
    totalCount: checks.length,
    checks
  };
}

// src/lib/utils/reports.ts
import { createHash } from "node:crypto";
import ExcelJS from "exceljs";
var DEFAULT_DASHBOARD_WIDGETS = [
  { id: "kpi_sales", visible: true, order: 0, cols: 1 },
  { id: "kpi_profit", visible: true, order: 1, cols: 1 },
  { id: "kpi_receivables_payables", visible: true, order: 2, cols: 1 },
  { id: "analytics_by_period", visible: true, order: 3, cols: 3 },
  { id: "analytics_by_product", visible: true, order: 4, cols: 2 },
  { id: "analytics_by_staff", visible: true, order: 5, cols: 1 }
];
function normalizeDashboardWidgets(input) {
  const seen = /* @__PURE__ */ new Set();
  const normalized = [];
  for (const w of input) {
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    normalized.push({
      id: w.id,
      visible: Boolean(w.visible),
      order: Number.isFinite(w.order) ? w.order : normalized.length,
      cols: w.cols === 1 || w.cols === 2 || w.cols === 3 ? w.cols : 1
    });
  }
  for (const fallback of DEFAULT_DASHBOARD_WIDGETS) {
    if (!seen.has(fallback.id)) {
      normalized.push({ ...fallback, order: normalized.length });
    }
  }
  return normalized.sort((a, b) => a.order - b.order).map((w, idx) => ({ ...w, order: idx }));
}
async function buildReportWorkbookBuffer(params) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "RetailPro";
  workbook.created = /* @__PURE__ */ new Date();
  const safeSheetName = params.sheetTitle.slice(0, 31).replace(/[*?:\\/[\]]/g, "_");
  const sheet = workbook.addWorksheet(safeSheetName || "Report");
  sheet.addRow([params.reportTitle]);
  sheet.getRow(1).font = { bold: true, size: 14 };
  if (params.subtitle) {
    sheet.addRow([params.subtitle]);
    sheet.getRow(2).font = { italic: true, size: 10, color: { argb: "FF475569" } };
  }
  sheet.addRow([]);
  const headerRowIdx = params.subtitle ? 4 : 3;
  const headerValues = params.columns.map((c) => c.header);
  const headerRow = sheet.addRow(headerValues);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF0F766E" }
  };
  for (const r of params.rows) {
    const rowValues = params.columns.map((col) => {
      const val = r[col.key];
      if (val === null || val === void 0) return "";
      if (col.format === "date" && typeof val === "string" && val.length >= 10) {
        const dt = new Date(val);
        return Number.isNaN(dt.getTime()) ? val : dt;
      }
      if (col.format === "currency_usd" || col.format === "currency_khr" || col.format === "integer" || col.format === "percent") {
        const num = Number(val);
        return Number.isFinite(num) ? num : 0;
      }
      return String(val);
    });
    const addedRow = sheet.addRow(rowValues);
    params.columns.forEach((col, colIdx) => {
      const cell = addedRow.getCell(colIdx + 1);
      if (col.format === "currency_usd") {
        cell.numFmt = "$#,##0.00";
      } else if (col.format === "currency_khr") {
        cell.numFmt = '#,##0 "KHR"';
      } else if (col.format === "integer") {
        cell.numFmt = "#,##0";
      } else if (col.format === "percent") {
        cell.numFmt = '0.00"%"';
      } else if (col.format === "date") {
        cell.numFmt = "yyyy-mm-dd";
      }
    });
  }
  params.columns.forEach((col, idx) => {
    const column = sheet.getColumn(idx + 1);
    column.width = col.width ?? Math.max(14, Math.min(40, col.header.length + 6));
  });
  if (params.columns.length > 0) {
    sheet.autoFilter = {
      from: { row: headerRowIdx, column: 1 },
      to: { row: headerRowIdx + params.rows.length, column: params.columns.length }
    };
  }
  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}
function normalizeMimeType(mimeType) {
  const base = mimeType.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  if (base === "image/jpg" || base === "image/pjpeg") return "image/jpeg";
  if (base === "image/x-png") return "image/png";
  return base;
}
function detectFileMimeFromMagicBytes(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return "image/jpeg";
  }
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) {
    return "image/png";
  }
  if (bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 && bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80) {
    return "image/webp";
  }
  if (bytes.length >= 6 && bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 56 && (bytes[4] === 55 || bytes[4] === 57) && bytes[5] === 97) {
    return "image/gif";
  }
  const scanLimit = Math.min(bytes.length - 5, 16);
  for (let i = 0; i <= scanLimit; i += 1) {
    if (bytes[i] === 37 && bytes[i + 1] === 80 && bytes[i + 2] === 68 && bytes[i + 3] === 70 && bytes[i + 4] === 45) {
      return "application/pdf";
    }
  }
  return null;
}
function validateFileUploadPolicy(params) {
  const mime = normalizeMimeType(params.mimeType);
  const allowed = params.allowedMimeTypes.map((m) => normalizeMimeType(m));
  if (!allowed.includes(mime)) {
    return { ok: false, reason: "FILE_TYPE_NOT_ALLOWED" };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0 || params.sizeBytes > params.maxFileSizeBytes) {
    return { ok: false, reason: "FILE_TOO_LARGE" };
  }
  return { ok: true };
}
function validateUploadedFileContent(params) {
  if (!params.buffer || !Number.isFinite(params.buffer.byteLength) || params.buffer.byteLength <= 0 || params.buffer.byteLength > params.maxFileSizeBytes) {
    return { ok: false, reason: "FILE_TOO_LARGE" };
  }
  const detected = detectFileMimeFromMagicBytes(params.buffer);
  if (!detected) {
    return { ok: false, reason: "FILE_TYPE_NOT_ALLOWED" };
  }
  const allowed = params.allowedMimeTypes.map((m) => normalizeMimeType(m));
  if (!allowed.includes(detected)) {
    return { ok: false, reason: "FILE_TYPE_NOT_ALLOWED" };
  }
  const declared = params.declaredMimeType ? normalizeMimeType(params.declaredMimeType) : "";
  if (declared && declared !== "application/octet-stream" && declared !== detected) {
    return { ok: false, reason: "FILE_TYPE_NOT_ALLOWED" };
  }
  return { ok: true, detectedMimeType: detected };
}
function sanitizeStorageFilename(filename) {
  const cleaned = filename.trim().replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.{2,}/g, ".");
  return cleaned.slice(0, 120) || "file";
}
function computeSha256Hex(payload) {
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  return createHash("sha256").update(serialized, "utf8").digest("hex");
}
function validateBackupForRestore(params) {
  if (params.status !== "COMPLETED" || !params.snapshotPayload) {
    return { ok: false, reason: "Backup snapshot is incomplete or missing payload." };
  }
  if (!params.schemaVersion.startsWith("phase-")) {
    return { ok: false, reason: "Incompatible backup schema version." };
  }
  const actualChecksum = computeSha256Hex(params.snapshotPayload);
  if (actualChecksum !== params.checksumSha256) {
    return { ok: false, reason: "Checksum mismatch: backup snapshot failed integrity verification." };
  }
  return { ok: true };
}
function formatDocumentSequencePreview(seq) {
  const nextNum = Math.max(seq.startingNumber, seq.currentNumber + 1);
  return `${seq.prefix}-${seq.sequenceYear}-${String(nextNum).padStart(seq.digitLength, "0")}`;
}

// src/modules/auth/server-guard.ts
import crypto from "crypto";

// src/modules/auth/username-fallback.ts
function deriveBaseUsernameFromEmail(email, id) {
  const local = String(email ?? "").split("@")[0]?.toLowerCase() ?? "";
  const cleaned = local.replace(/[^a-z0-9._-]+/g, "_").replace(/^[._-]+|[._-]+$/g, "");
  if (cleaned.length >= 3) {
    return cleaned.slice(0, 24);
  }
  const base = cleaned || "user";
  const suffix = id.replace(/-/g, "").slice(0, 4) || "0001";
  return `${base}_${suffix}`.slice(0, 24);
}
function resolveLegacyUsernameMap(rows) {
  const sorted = [...rows].sort((a, b) => {
    const timeA = a.created_at ? Date.parse(a.created_at) : 0;
    const timeB = b.created_at ? Date.parse(b.created_at) : 0;
    if (timeA !== timeB) return timeA - timeB;
    return a.id.localeCompare(b.id);
  });
  const baseCounts = /* @__PURE__ */ new Map();
  const used = /* @__PURE__ */ new Set();
  const result = /* @__PURE__ */ new Map();
  for (const row of sorted) {
    const base = deriveBaseUsernameFromEmail(row.email, row.id);
    const rank = (baseCounts.get(base) ?? 0) + 1;
    baseCounts.set(base, rank);
    let candidate = rank === 1 ? base : `${base}_${rank}`;
    if (used.has(candidate)) {
      const suffix = row.id.replace(/-/g, "").slice(0, 7) || String(rank);
      candidate = `${candidate.slice(0, 24)}_${suffix}`;
    }
    used.add(candidate);
    result.set(row.id, candidate);
  }
  return result;
}

// src/modules/auth/server-guard.ts
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return null;
  }
  const token = header.slice("Bearer ".length).trim();
  return token.length > 0 ? token : null;
}
function extractSessionIdFromVerifiedJwt(token, userId) {
  try {
    const parts = token.split(".");
    if (parts.length === 3 && parts[1]) {
      const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
      const payload = JSON.parse(payloadJson);
      if (typeof payload.session_id === "string" && payload.session_id.trim().length > 0) {
        return payload.session_id.trim();
      }
    }
  } catch {
  }
  return crypto.createHash("sha256").update(`fallback:${userId}`).digest("hex").slice(0, 32);
}
function computeEffectivePermissions(rolePermissions, userOverrides) {
  return PERMISSION_CATALOG.map((p) => p.key).filter(
    (key) => evaluatePermission(rolePermissions, userOverrides, key).allowed
  );
}
var AUTH_CACHE_TTL_MS = 2e4;
var LAST_ACTIVE_THROTTLE_MS = 5 * 6e4;
var identityCache = /* @__PURE__ */ new Map();
function invalidateAuthCache(userId) {
  if (userId) {
    identityCache.delete(userId);
    return;
  }
  identityCache.clear();
}
function requireAuthAndPermission(requiredPermission, options) {
  return async (req, _res, next) => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        throw new AppError("AUTH_UNAUTHORIZED");
      }
      const anonClient = createServerAnonSupabaseClient(token);
      const { data: userData, error: userError } = await anonClient.auth.getUser(token);
      if (userError || !userData.user) {
        throw new AppError("AUTH_UNAUTHORIZED");
      }
      const userId = userData.user.id;
      const authSessionId = extractSessionIdFromVerifiedJwt(token, userId);
      const adminClient = createServerAdminSupabaseClient();
      const { data: sessionRow } = await adminClient.from("user_sessions").select("id, revoked_at, last_active_at").eq("user_id", userId).eq("auth_session_id", authSessionId).maybeSingle();
      if (sessionRow?.revoked_at) {
        throw new AppError("AUTH_SESSION_REVOKED");
      }
      if (!sessionRow && !options?.allowUnregisteredSession) {
        throw new AppError("AUTH_SESSION_REVOKED");
      }
      const now = Date.now();
      let cached = identityCache.get(userId);
      if (!cached || cached.expiresAt <= now) {
        let profileQuery = await adminClient.from("user_profiles").select(
          "id, username, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, roles(role_key, name_en, name_km)"
        ).eq("id", userId).is("deleted_at", null).single();
        if (profileQuery.error && (profileQuery.error.code === "42703" || profileQuery.error.message?.toLowerCase().includes("username"))) {
          const legacyQuery = await adminClient.from("user_profiles").select(
            "id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, roles(role_key, name_en, name_km)"
          ).eq("id", userId).is("deleted_at", null).single();
          profileQuery = {
            ...legacyQuery,
            data: legacyQuery.data ? {
              ...legacyQuery.data,
              username: deriveBaseUsernameFromEmail(legacyQuery.data.email, userId)
            } : null
          };
        }
        const { data: profileRow, error: profileError } = profileQuery;
        if (profileError || !profileRow || !profileRow.is_active) {
          identityCache.delete(userId);
          throw new AppError("AUTH_UNAUTHORIZED");
        }
        const roleRel = profileRow.roles;
        const resolvedRole = Array.isArray(roleRel) ? roleRel[0] : roleRel;
        const roleKey = resolvedRole?.role_key ?? "cashier";
        const [{ data: rolePermsRows }, { data: overrideRows }] = await Promise.all([
          adminClient.from("role_permissions").select("permissions(permission_key)").eq("role_id", profileRow.role_id),
          adminClient.from("user_permission_overrides").select("effect, permissions(permission_key)").eq("user_id", profileRow.id)
        ]);
        const rolePermissions = (rolePermsRows ?? []).map((row) => {
          const perm = row.permissions;
          return perm?.permission_key;
        }).filter((k) => Boolean(k));
        const userOverrides = (overrideRows ?? []).map((row) => {
          const perm = row.permissions;
          if (!perm?.permission_key) {
            return null;
          }
          return {
            permissionKey: perm.permission_key,
            effect: row.effect
          };
        }).filter((o) => Boolean(o));
        const effectivePermissions = computeEffectivePermissions(rolePermissions, userOverrides);
        const derivedUsername = typeof profileRow.username === "string" && profileRow.username.trim().length > 0 ? profileRow.username.trim().toLowerCase() : deriveBaseUsernameFromEmail(profileRow.email, profileRow.id);
        cached = {
          profile: {
            id: profileRow.id,
            username: derivedUsername,
            email: profileRow.email ?? null,
            fullNameEn: profileRow.full_name_en,
            fullNameKm: profileRow.full_name_km,
            phone: profileRow.phone,
            roleId: profileRow.role_id,
            roleKey,
            roleNameEn: resolvedRole?.name_en,
            roleNameKm: resolvedRole?.name_km,
            isActive: profileRow.is_active,
            preferredLocale: profileRow.preferred_locale,
            preferredTheme: profileRow.preferred_theme
          },
          rolePermissions,
          userOverrides,
          effectivePermissions,
          expiresAt: now + AUTH_CACHE_TTL_MS
        };
        identityCache.set(userId, cached);
      }
      if (requiredPermission) {
        const evalResult = evaluatePermission(
          cached.rolePermissions,
          cached.userOverrides,
          requiredPermission
        );
        if (!evalResult.allowed) {
          logger.warn("auth", "permission_denied", {
            userId: cached.profile.id,
            requiredPermission,
            source: evalResult.source
          });
          throw new AppError("AUTH_FORBIDDEN");
        }
      }
      if (sessionRow && !sessionRow.revoked_at) {
        const lastActiveMs = sessionRow.last_active_at ? Date.parse(sessionRow.last_active_at) : 0;
        if (!Number.isFinite(lastActiveMs) || now - lastActiveMs >= LAST_ACTIVE_THROTTLE_MS) {
          void adminClient.from("user_sessions").update({ last_active_at: new Date(now).toISOString() }).eq("id", sessionRow.id).then(
            () => void 0,
            () => void 0
          );
        }
      }
      req.auth = {
        userId: cached.profile.id,
        authSessionId,
        profile: cached.profile,
        rolePermissions: cached.rolePermissions,
        userOverrides: cached.userOverrides,
        effectivePermissions: cached.effectivePermissions
      };
      next();
    } catch (error) {
      next(error);
    }
  };
}

// src/modules/inventory/shared.ts
import { z as z2 } from "zod";

// src/lib/utils/inventory.ts
function resolveVariantSpecs(product, variant) {
  const lengthCm = variant.lengthCmOverride ?? product.lengthCm ?? null;
  const widthCm = variant.widthCmOverride ?? product.widthCm ?? null;
  const heightCm = variant.heightCmOverride ?? product.heightCm ?? null;
  const computedVol = lengthCm !== null && widthCm !== null && heightCm !== null ? Number((lengthCm * widthCm * heightCm).toFixed(2)) : null;
  return {
    weightKg: variant.weightKgOverride ?? product.weightKg ?? null,
    lengthCm,
    widthCm,
    heightCm,
    volumeCm3: variant.volumeCm3Override ?? product.volumeCm3 ?? computedVol,
    effectiveLocationId: variant.locationOverrideId ?? product.defaultLocationId ?? null
  };
}
function computeLocationUtilization(params) {
  const pcsPct = params.maxPcsCapacity && params.maxPcsCapacity > 0 ? Number((params.usedPcs / params.maxPcsCapacity * 100).toFixed(1)) : null;
  const volumePct = params.maxVolumeCm3 && params.maxVolumeCm3 > 0 ? Number((params.usedVolumeCm3 / params.maxVolumeCm3 * 100).toFixed(1)) : null;
  const weightPct = params.maxWeightKg && params.maxWeightKg > 0 ? Number((params.usedWeightKg / params.maxWeightKg * 100).toFixed(1)) : null;
  const pcts = [pcsPct, volumePct, weightPct].filter((p) => p !== null);
  const maxPct = pcts.length > 0 ? Math.max(...pcts) : 0;
  let status = "OK";
  if (maxPct > 100) status = "EXCEEDED";
  else if (maxPct >= 85) status = "WARNING";
  return {
    usedPcs: params.usedPcs,
    usedVolumeCm3: Number(params.usedVolumeCm3.toFixed(2)),
    usedWeightKg: Number(params.usedWeightKg.toFixed(3)),
    pcsPct,
    volumePct,
    weightPct,
    status
  };
}
function assertNotSelfApproval(requesterId, approverId) {
  if (requesterId === approverId) {
    throw new AppError("SELF_APPROVAL_FORBIDDEN");
  }
}
function evaluateAdjustmentRequiresApproval(params) {
  if (params.adjustmentKind === "OPENING_STOCK") {
    if (params.requesterRoleKey === "admin") {
      return true;
    }
    return true;
  }
  const totalShortageKhr = params.totalShortageUsd * params.fxRateUsdToKhr;
  if (params.rules.length === 0) {
    return true;
  }
  const matching = params.rules.filter((rule) => {
    const roleMatch = !rule.roleKey || rule.roleKey === params.requesterRoleKey;
    const catMatch = !rule.categoryId || params.productCategoryIds.includes(rule.categoryId);
    return roleMatch && catMatch;
  });
  if (matching.length === 0) {
    return true;
  }
  const minPcs = Math.min(...matching.map((r) => r.autoApproveMaxPcs));
  const minUsd = Math.min(...matching.map((r) => r.autoApproveMaxShortageUsd));
  const minKhr = Math.min(...matching.map((r) => r.autoApproveMaxShortageKhr));
  const withinAutoApprove = params.totalAbsPcs <= minPcs && params.totalShortageUsd <= minUsd && totalShortageKhr <= minKhr;
  return !withinAutoApprove;
}
function computeStockCountLineVariance(params) {
  const reconciledSystemPcs = params.concurrencyMode === "BLOCK_OPERATIONS" ? params.snapshotSystemPcs : params.snapshotSystemPcs + params.subsequentMovementPcs;
  const variancePcs = params.physicalCountedPcs - reconciledSystemPcs;
  const varianceUsd = Number((variancePcs * params.unitWacUsd).toFixed(4));
  const financialClassification = variancePcs < 0 ? "EXPENSE_LOSS" : variancePcs > 0 ? "INVENTORY_ADJUSTMENT" : "NONE";
  return {
    reconciledSystemPcs,
    variancePcs,
    varianceUsd,
    financialClassification
  };
}

// src/services/audit-service.ts
function buildImmutableAuditRecord(input) {
  return {
    actor_user_id: input.actorUserId,
    action: input.action,
    module: input.module,
    record_id: input.recordId,
    before_value: input.beforeValue === void 0 ? null : redactSensitiveData(input.beforeValue),
    after_value: input.afterValue === void 0 ? null : redactSensitiveData(input.afterValue),
    metadata: input.metadata ? redactSensitiveData(input.metadata) : {}
  };
}

// src/modules/inventory/shared.ts
var uuidParamSchema = z2.string().uuid();
function requireUuid(value) {
  return parseWithAppError(uuidParamSchema, value);
}
async function writePhase3Audit(params) {
  const adminClient = createServerAdminSupabaseClient();
  const record = buildImmutableAuditRecord(params);
  const { error } = await adminClient.from("audit_logs").insert(record);
  if (error) {
    logger.error("audit", "phase3_insert_failed", {
      module: params.module,
      action: params.action
    });
  }
}
function mapPostgresError(error) {
  const msg = error?.message ?? "";
  if (msg.includes("STOCK_INSUFFICIENT")) {
    return new AppError("STOCK_INSUFFICIENT", { cause: error });
  }
  if (msg.includes("AUTH_FORBIDDEN")) {
    return new AppError("AUTH_FORBIDDEN", { cause: error });
  }
  if (msg.includes("SELF_APPROVAL_FORBIDDEN")) {
    return new AppError("SELF_APPROVAL_FORBIDDEN", { cause: error });
  }
  if (msg.includes("COUNT_SESSION_LOCKED")) {
    return new AppError("COUNT_SESSION_LOCKED", { cause: error });
  }
  if (msg.includes("BUDGET_EXCEEDED")) {
    return new AppError("BUDGET_EXCEEDED", { cause: error });
  }
  if (msg.includes("OVER_RECEIVING_FORBIDDEN")) {
    return new AppError("OVER_RECEIVING_FORBIDDEN", { cause: error });
  }
  if (msg.includes("OVER_RETURN_FORBIDDEN")) {
    return new AppError("OVER_RETURN_FORBIDDEN", { cause: error });
  }
  if (msg.includes("CREDIT_LIMIT_EXCEEDED")) {
    return new AppError("CREDIT_LIMIT_EXCEEDED", { cause: error });
  }
  if (msg.includes("WALK_IN_CREDIT_FORBIDDEN")) {
    return new AppError("WALK_IN_CREDIT_FORBIDDEN", { cause: error });
  }
  if (msg.includes("DISCOUNT_LIMIT_EXCEEDED")) {
    return new AppError("DISCOUNT_LIMIT_EXCEEDED", { cause: error });
  }
  if (msg.includes("CASH_SESSION_ALREADY_OPEN")) {
    return new AppError("CASH_SESSION_ALREADY_OPEN", { cause: error });
  }
  if (msg.includes("CASH_SESSION_CLOSED")) {
    return new AppError("CASH_SESSION_CLOSED", { cause: error });
  }
  if (msg.includes("SALE_ALREADY_VOIDED")) {
    return new AppError("SALE_ALREADY_VOIDED", { cause: error });
  }
  if (msg.includes("OVERPAYMENT_FORBIDDEN")) {
    return new AppError("OVERPAYMENT_FORBIDDEN", { cause: error });
  }
  if (msg.includes("PAYMENT_REVERSED")) {
    return new AppError("PAYMENT_REVERSED", { cause: error });
  }
  if (msg.includes("UNBALANCED_JOURNAL_ENTRY")) {
    return new AppError("UNBALANCED_JOURNAL_ENTRY", { cause: error });
  }
  if (msg.includes("FINANCIAL_PERIOD_CLOSED")) {
    return new AppError("FINANCIAL_PERIOD_CLOSED", { cause: error });
  }
  if (msg.includes("DUPLICATE_LEDGER_POSTING")) {
    return new AppError("DUPLICATE_LEDGER_POSTING", { cause: error });
  }
  if (msg.includes("NOT_FOUND")) {
    return new AppError("NOT_FOUND", { cause: error });
  }
  if (msg.includes("VALIDATION_FAILED")) {
    return new AppError("VALIDATION_FAILED", { cause: error });
  }
  if (msg.includes("CONFLICT_DUPLICATE") || error?.code === "23505") {
    return new AppError("CONFLICT_DUPLICATE", { cause: error });
  }
  if (error?.code === "23503") {
    return new AppError("REFERENCED_RECORD_PROTECTED", { cause: error });
  }
  return new AppError("INTERNAL_ERROR", { cause: error });
}
async function assertNoActiveModeALock() {
  const adminClient = createServerAdminSupabaseClient();
  const { count, error } = await adminClient.from("stock_count_sessions").select("id", { count: "exact", head: true }).eq("concurrency_mode", "BLOCK_OPERATIONS").in("status", ["COUNTING", "RECOUNT_REQUIRED", "PENDING_APPROVAL"]);
  if (error) {
    throw mapPostgresError(error);
  }
  if ((count ?? 0) > 0) {
    throw new AppError("COUNT_SESSION_LOCKED");
  }
}
async function getActiveStoreSettings() {
  const adminClient = createServerAdminSupabaseClient();
  const [{ data: wh, error: whErr }, { data: settings }] = await Promise.all([
    adminClient.from("warehouses").select("id").eq("code", "WH-MAIN").single(),
    adminClient.from("system_settings").select("exchange_rate_usd_to_khr").eq("id", 1).maybeSingle()
  ]);
  if (whErr || !wh) {
    throw new AppError("CONFIG_MISSING", {
      message: "WH-MAIN warehouse is not configured."
    });
  }
  return {
    warehouseId: wh.id,
    fxRateUsdToKhr: Number(settings?.exchange_rate_usd_to_khr ?? 4100)
  };
}
async function approveStockAdjustmentById(params) {
  await assertNoActiveModeALock();
  const adminClient = createServerAdminSupabaseClient();
  const { warehouseId } = await getActiveStoreSettings();
  const { data: adj, error: findErr } = await adminClient.from("stock_adjustments").select("*, stock_adjustment_items(*)").eq("id", params.adjustmentId).single();
  if (findErr || !adj) throw new AppError("NOT_FOUND");
  if (adj.posted_at || adj.status === "APPROVED") {
    throw new AppError("CONFLICT_DUPLICATE", {
      messages: {
        en: "This stock adjustment has already been approved and posted.",
        km: "\u1780\u17B6\u179A\u1780\u17C2\u178F\u1798\u17D2\u179A\u17BC\u179C\u179F\u17D2\u178F\u17BB\u1780\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u17A2\u1793\u17BB\u1798\u17D0\u178F \u1793\u17B7\u1784\u1780\u178F\u17CB\u178F\u17D2\u179A\u17B6\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
      }
    });
  }
  assertNotSelfApproval(adj.requested_by, params.approverUserId);
  const items = adj.stock_adjustment_items ?? [];
  for (const item of items) {
    const movementType = adj.adjustment_kind === "OPENING_STOCK" ? "OPENING_STOCK" : item.quantity_delta_pcs > 0 ? "ADJUSTMENT_IN" : "ADJUSTMENT_OUT";
    const { error: movErr } = await adminClient.rpc("apply_stock_movement", {
      p_variant_id: item.variant_id,
      p_warehouse_id: warehouseId,
      p_location_id: item.location_id,
      p_stock_condition: item.stock_condition,
      p_movement_type: movementType,
      p_quantity_delta_pcs: item.quantity_delta_pcs,
      p_unit_cost_usd_snapshot: Number(item.unit_cost_usd_snapshot),
      p_fx_rate_snapshot: Number(adj.fx_rate_snapshot),
      p_reference_type: "STOCK_ADJUSTMENT",
      p_reference_id: adj.id,
      p_reference_number: adj.adjustment_number,
      p_reason_id: item.reason_id,
      p_reason_snapshot: item.reason_snapshot ?? adj.reason_snapshot,
      p_notes: adj.notes,
      p_actor_user_id: params.approverUserId
    });
    if (movErr) throw mapPostgresError(movErr);
  }
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const { error: updErr } = await adminClient.from("stock_adjustments").update({
    status: "APPROVED",
    approved_by: params.approverUserId,
    approved_at: nowIso,
    posted_at: nowIso
  }).eq("id", adj.id);
  if (updErr) throw mapPostgresError(updErr);
  await writePhase3Audit({
    actorUserId: params.approverUserId,
    action: "STOCK_ADJUSTMENT",
    module: "stock_adjustments",
    recordId: adj.id,
    afterValue: {
      adjustmentNumber: adj.adjustment_number,
      status: "APPROVED",
      totalShortageUsd: adj.total_shortage_usd,
      totalSurplusUsd: adj.total_surplus_usd,
      ...params.via ? { via: params.via } : {}
    }
  });
  return { adjustmentNumber: String(adj.adjustment_number) };
}

// src/modules/admin/routes.ts
function mapNotificationRow(row) {
  return {
    id: String(row.id),
    recipientUserId: row.recipient_user_id ?? null,
    targetPermission: row.target_permission ?? null,
    notificationType: String(row.notification_type),
    priority: String(row.priority),
    groupKey: String(row.group_key),
    titleEn: String(row.title_en),
    titleKm: String(row.title_km),
    bodyEn: String(row.body_en),
    bodyKm: String(row.body_km),
    entityType: row.entity_type ?? null,
    entityId: row.entity_id ?? null,
    actionStatus: String(row.action_status ?? "NONE"),
    actionedBy: row.actioned_by ?? null,
    actionedAt: row.actioned_at ?? null,
    emailRequested: Boolean(row.email_requested),
    deliveryStatus: String(row.delivery_status ?? "IN_APP_ONLY"),
    retryCount: Number(row.retry_count ?? 0),
    lastError: row.last_error ?? null,
    isRead: Boolean(row.is_read),
    readAt: row.read_at ?? null,
    isArchived: Boolean(row.is_archived),
    createdAt: String(row.created_at)
  };
}
function createPhase7AdminRouter() {
  const router = Router();
  router.get(
    "/notifications",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const typeFilter = typeof req.query.type === "string" ? req.query.type.trim() : "";
        const priorityFilter = typeof req.query.priority === "string" ? req.query.priority.trim() : "";
        const q = typeof req.query.q === "string" ? req.query.q.trim().toLowerCase() : "";
        const includeArchived = req.query.archived === "true";
        const unreadOnly = req.query.unreadOnly === "true";
        const adminClient = createServerAdminSupabaseClient();
        const [{ data, error }, { data: pref }] = await Promise.all([
          adminClient.from("notifications").select("*").is("deleted_at", null).order("created_at", { ascending: false }).limit(150),
          adminClient.from("notification_preferences").select("*").eq("user_id", auth.userId).maybeSingle()
        ]);
        if (error) throw mapPostgresError(error);
        const perms = new Set(auth.effectivePermissions);
        const visible = (data ?? []).filter((row) => !row.recipient_user_id || row.recipient_user_id === auth.userId).filter(
          (row) => !row.target_permission || perms.has(row.target_permission) || perms.has("settings.manage")
        ).filter((row) => includeArchived ? true : !row.is_archived).filter((row) => unreadOnly ? !row.is_read : true).filter((row) => typeFilter ? row.notification_type === typeFilter : true).filter((row) => priorityFilter ? row.priority === priorityFilter : true).filter((row) => {
          if (!q) return true;
          return String(row.title_en).toLowerCase().includes(q) || String(row.title_km).toLowerCase().includes(q) || String(row.body_en).toLowerCase().includes(q) || String(row.body_km).toLowerCase().includes(q);
        }).map((row) => mapNotificationRow(row));
        res.json({
          ok: true,
          notifications: visible,
          preferences: pref ? {
            userId: pref.user_id,
            inAppEnabled: pref.in_app_enabled,
            emailEnabled: pref.email_enabled,
            enabledTypes: pref.enabled_types,
            minPriority: pref.min_priority
          } : {
            userId: auth.userId,
            inAppEnabled: true,
            emailEnabled: false,
            enabledTypes: [
              "LOW_STOCK",
              "OUT_OF_STOCK",
              "PURCHASE",
              "STOCK_ADJUSTMENT",
              "PENDING_EXPENSE_APPROVAL",
              "SALES",
              "CUSTOMER_DEBT",
              "SUPPLIER_PAYMENT",
              "BACKUP_SUCCESS",
              "BACKUP_FAILURE"
            ],
            minPriority: "LOW"
          }
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/notifications/sync-alerts",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: balances },
          { data: pendingExpenses },
          { data: pendingPos },
          { data: pendingStockAdj },
          { data: overdueCustomers },
          { data: pref }
        ] = await Promise.all([
          adminClient.from("inventory_balances").select("id, variant_id, quantity_pcs, stock_condition, product_variants(sku, min_stock_pcs)").eq("stock_condition", "AVAILABLE"),
          adminClient.from("expenses").select("id, expense_number, title_en, title_km, amount_usd").eq("status", "SUBMITTED").limit(30),
          adminClient.from("purchase_orders").select("id, po_number, subtotal_usd").eq("status", "SUBMITTED").limit(30),
          adminClient.from("stock_adjustments").select("id, adjustment_number, notes, reason_snapshot").eq("status", "PENDING_APPROVAL").limit(30),
          adminClient.from("customers").select("id, customer_code, name_en, name_km, outstanding_balance_usd").gt("outstanding_balance_usd", 0).limit(30),
          adminClient.from("notification_preferences").select("email_enabled").eq("user_id", auth.userId).maybeSingle()
        ]);
        const emailRequested = Boolean(pref?.email_enabled);
        const deliveryStatus = emailRequested ? "PENDING" : "IN_APP_ONLY";
        const candidates = [];
        for (const b of balances ?? []) {
          const qty = Number(b.quantity_pcs ?? 0);
          const vRel = b.product_variants;
          const threshold = Number(vRel?.min_stock_pcs ?? 5);
          const sku = vRel?.sku ?? b.variant_id.slice(0, 8);
          if (qty === 0) {
            candidates.push({
              target_permission: "inventory.view",
              notification_type: "OUT_OF_STOCK",
              priority: "CRITICAL",
              group_key: "STOCK",
              dedupe_key: `OUT_OF_STOCK:${b.id}`,
              title_en: `Out of Stock: ${sku}`,
              title_km: `\u17A2\u179F\u17CB\u179F\u17D2\u178F\u17BB\u1780\u17D6 ${sku}`,
              body_en: `Variant ${sku} has 0 PCS available in WH-MAIN.`,
              body_km: `\u1791\u17C6\u1793\u17B7\u1789 ${sku} \u1798\u17B6\u1793\u179F\u17D2\u178F\u17BB\u1780 0 PCS \u1793\u17C5 WH-MAIN\u17D4`,
              entity_type: "INVENTORY_BALANCE",
              entity_id: b.id,
              action_status: "NONE",
              email_requested: emailRequested,
              delivery_status: deliveryStatus
            });
          } else if (qty <= threshold) {
            candidates.push({
              target_permission: "inventory.view",
              notification_type: "LOW_STOCK",
              priority: "HIGH",
              group_key: "STOCK",
              dedupe_key: `LOW_STOCK:${b.id}`,
              title_en: `Low Stock Alert: ${sku}`,
              title_km: `\u179F\u17D2\u178F\u17BB\u1780\u1791\u17B6\u1794\u17D6 ${sku}`,
              body_en: `Variant ${sku} has ${qty} PCS left (threshold: ${threshold}).`,
              body_km: `\u1791\u17C6\u1793\u17B7\u1789 ${sku} \u1793\u17C5\u179F\u179B\u17CB ${qty} PCS (\u1780\u1798\u17D2\u179A\u17B7\u178F\u1780\u17C6\u178E\u178F\u17CB ${threshold})\u17D4`,
              entity_type: "INVENTORY_BALANCE",
              entity_id: b.id,
              action_status: "NONE",
              email_requested: emailRequested,
              delivery_status: deliveryStatus
            });
          }
        }
        for (const ex of pendingExpenses ?? []) {
          candidates.push({
            target_permission: "expenses.approve",
            notification_type: "PENDING_EXPENSE_APPROVAL",
            priority: "HIGH",
            group_key: "EXPENSE_APPROVALS",
            dedupe_key: `EXPENSE_PENDING:${ex.id}`,
            title_en: `Expense Approval Needed: ${ex.expense_number}`,
            title_km: `\u179A\u1784\u17CB\u1785\u17B6\u17C6\u17A2\u1793\u17BB\u1798\u17D0\u178F\u1785\u17C6\u178E\u17B6\u1799\u17D6 ${ex.expense_number}`,
            body_en: `${ex.title_en} ($${Number(ex.amount_usd ?? 0).toFixed(2)})`,
            body_km: `${ex.title_km} ($${Number(ex.amount_usd ?? 0).toFixed(2)})`,
            entity_type: "EXPENSE",
            entity_id: ex.id,
            action_status: "PENDING",
            email_requested: emailRequested,
            delivery_status: deliveryStatus
          });
        }
        for (const po of pendingPos ?? []) {
          candidates.push({
            target_permission: "purchases.approve",
            notification_type: "PURCHASE",
            priority: "NORMAL",
            group_key: "PURCHASING",
            dedupe_key: `PO_PENDING:${po.id}`,
            title_en: `PO Pending Approval: ${po.po_number}`,
            title_km: `PO \u179A\u1784\u17CB\u1785\u17B6\u17C6\u17A2\u1793\u17BB\u1798\u17D0\u178F\u17D6 ${po.po_number}`,
            body_en: `Purchase Order ${po.po_number} ($${Number(po.subtotal_usd ?? 0).toFixed(2)}) awaiting approval.`,
            body_km: `\u1780\u17B6\u179A\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789 ${po.po_number} ($${Number(po.subtotal_usd ?? 0).toFixed(2)}) \u179A\u1784\u17CB\u1785\u17B6\u17C6\u1780\u17B6\u179A\u17A2\u1793\u17BB\u1798\u17D0\u178F\u17D4`,
            entity_type: "PURCHASE_ORDER",
            entity_id: po.id,
            action_status: "PENDING",
            email_requested: emailRequested,
            delivery_status: deliveryStatus
          });
        }
        for (const sa of pendingStockAdj ?? []) {
          const reasonSnap = sa.reason_snapshot ?? null;
          const bodyEn = sa.notes || reasonSnap?.name_en || "Pending manager approval.";
          const bodyKm = sa.notes || reasonSnap?.name_km || "\u179A\u1784\u17CB\u1785\u17B6\u17C6\u1780\u17B6\u179A\u17A2\u1793\u17BB\u1798\u17D0\u178F\u1796\u17B8\u17A2\u17D2\u1793\u1780\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u1784\u17D4";
          candidates.push({
            target_permission: "inventory.approve",
            notification_type: "STOCK_ADJUSTMENT",
            priority: "NORMAL",
            group_key: "STOCK",
            dedupe_key: `STOCK_ADJ_PENDING:${sa.id}`,
            title_en: `Stock Adjustment Pending: ${sa.adjustment_number}`,
            title_km: `\u1780\u17C2\u178F\u1798\u17D2\u179A\u17BC\u179C\u179F\u17D2\u178F\u17BB\u1780\u179A\u1784\u17CB\u1785\u17B6\u17C6\u17A2\u1793\u17BB\u1798\u17D0\u178F\u17D6 ${sa.adjustment_number}`,
            body_en: bodyEn,
            body_km: bodyKm,
            entity_type: "STOCK_ADJUSTMENT",
            entity_id: sa.id,
            action_status: "PENDING",
            email_requested: emailRequested,
            delivery_status: deliveryStatus
          });
        }
        for (const cu of overdueCustomers ?? []) {
          candidates.push({
            target_permission: "pos.access",
            notification_type: "CUSTOMER_DEBT",
            priority: "NORMAL",
            group_key: "RECEIVABLES",
            dedupe_key: `CUSTOMER_DEBT:${cu.id}`,
            title_en: `Outstanding Debt: ${cu.name_en}`,
            title_km: `\u1794\u17C6\u178E\u17BB\u179B\u17A2\u178F\u17B7\u1790\u17B7\u1787\u1793\u17D6 ${cu.name_km}`,
            body_en: `${cu.customer_code} owes $${Number(cu.outstanding_balance_usd ?? 0).toFixed(2)}.`,
            body_km: `${cu.customer_code} \u1787\u17C6\u1796\u17B6\u1780\u17CB $${Number(cu.outstanding_balance_usd ?? 0).toFixed(2)}\u17D4`,
            entity_type: "CUSTOMER",
            entity_id: cu.id,
            action_status: "NONE",
            email_requested: false,
            delivery_status: "IN_APP_ONLY"
          });
        }
        let created = 0;
        if (candidates.length > 0) {
          const { data: upserted } = await adminClient.from("notifications").upsert(candidates, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
          created = upserted?.length ?? 0;
        }
        res.json({ ok: true, syncedCount: created, checkedCount: candidates.length });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/notifications/:id",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(notificationUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from("notifications").select("id, recipient_user_id, target_permission").eq("id", id).is("deleted_at", null).maybeSingle();
        if (!existing) throw new AppError("NOT_FOUND");
        const perms = new Set(auth.effectivePermissions);
        const isAllowedRecipient = !existing.recipient_user_id || existing.recipient_user_id === auth.userId;
        const hasPerm = !existing.target_permission || perms.has(existing.target_permission) || perms.has("settings.manage");
        if (!isAllowedRecipient || !hasPerm) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const updates = {};
        if (body.isRead !== void 0) {
          updates.is_read = body.isRead;
          updates.read_at = body.isRead ? (/* @__PURE__ */ new Date()).toISOString() : null;
        }
        if (body.isArchived !== void 0) {
          updates.is_archived = body.isArchived;
        }
        if (body.softDelete) {
          updates.deleted_at = (/* @__PURE__ */ new Date()).toISOString();
        }
        const { data, error } = await adminClient.from("notifications").update(updates).eq("id", id).select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({ ok: true, notification: mapNotificationRow(data) });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/notifications/mark-all-read",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient.from("notifications").update({ is_read: true, read_at: (/* @__PURE__ */ new Date()).toISOString() }).is("deleted_at", null).eq("is_read", false).or(`recipient_user_id.is.null,recipient_user_id.eq.${auth.userId}`);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/notifications/preferences",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(notificationPreferencesSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient.from("notification_preferences").upsert(
          {
            user_id: auth.userId,
            in_app_enabled: body.inAppEnabled,
            email_enabled: body.emailEnabled,
            enabled_types: body.enabledTypes,
            min_priority: body.minPriority,
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          },
          { onConflict: "user_id" }
        );
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, preferences: { userId: auth.userId, ...body } });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/notifications/:id/retry-email",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: notif } = await adminClient.from("notifications").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
        if (!notif) throw new AppError("NOT_FOUND");
        const perms = new Set(auth.effectivePermissions);
        const isAllowedRecipient = !notif.recipient_user_id || notif.recipient_user_id === auth.userId;
        const hasPerm = !notif.target_permission || perms.has(notif.target_permission) || perms.has("settings.manage");
        if (!isAllowedRecipient || !hasPerm) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const webhookUrl = process.env.NOTIFICATION_EMAIL_WEBHOOK_URL?.trim();
        let nextStatus = "FAILED";
        let lastError = "No external email provider configured (NOTIFICATION_EMAIL_WEBHOOK_URL unset).";
        if (webhookUrl) {
          try {
            const resp = await fetch(webhookUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                notificationId: notif.id,
                titleEn: notif.title_en,
                bodyEn: notif.body_en,
                priority: notif.priority
              })
            });
            if (resp.ok) {
              nextStatus = "SENT";
              lastError = null;
            } else {
              lastError = `Webhook returned HTTP ${resp.status}`;
            }
          } catch (err) {
            lastError = err instanceof Error ? err.message : "Email dispatch failed";
          }
        }
        const { data: updated, error } = await adminClient.from("notifications").update({
          email_requested: true,
          delivery_status: nextStatus,
          retry_count: Number(notif.retry_count ?? 0) + 1,
          last_error: lastError
        }).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, notification: mapNotificationRow(updated) });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/notifications/:id/action",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(notificationActionSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: notif } = await adminClient.from("notifications").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
        if (!notif) throw new AppError("NOT_FOUND");
        if (notif.action_status !== "PENDING" || !notif.entity_id || !notif.entity_type) {
          throw new AppError("CONFLICT_DUPLICATE", {
            message: "This notification has already been actioned or has no pending workflow."
          });
        }
        const perms = new Set(auth.effectivePermissions);
        const targetId = String(notif.entity_id);
        if (notif.entity_type === "EXPENSE") {
          if (!perms.has("expenses.approve")) throw new AppError("AUTH_FORBIDDEN");
          if (body.decision === "APPROVE") {
            const { error } = await adminClient.rpc("approve_expense_atomic", {
              p_expense_id: targetId,
              p_actor_user_id: auth.userId
            });
            if (error) throw mapPostgresError(error);
          } else {
            const { data: exp } = await adminClient.from("expenses").select("*").eq("id", targetId).maybeSingle();
            if (!exp) throw new AppError("NOT_FOUND");
            if (exp.requested_by === auth.userId) throw new AppError("SELF_APPROVAL_FORBIDDEN");
            if (exp.status !== "DRAFT" && exp.status !== "SUBMITTED") {
              throw new AppError("CONFLICT_DUPLICATE", { message: "Expense already processed." });
            }
            const { error } = await adminClient.from("expenses").update({
              status: "REJECTED",
              rejected_by: auth.userId,
              rejected_at: (/* @__PURE__ */ new Date()).toISOString(),
              rejection_reason: body.reason || "Rejected from Notification Center"
            }).eq("id", targetId);
            if (error) throw mapPostgresError(error);
          }
          await writePhase3Audit({
            actorUserId: auth.userId,
            action: "EXPENSE_APPROVAL",
            module: "expenses",
            recordId: targetId,
            afterValue: { decision: body.decision, via: "notification_center" }
          });
        } else if (notif.entity_type === "PURCHASE_ORDER") {
          if (!perms.has("purchases.approve")) throw new AppError("AUTH_FORBIDDEN");
          if (body.decision === "APPROVE") {
            const { error } = await adminClient.rpc("approve_purchase_order", {
              p_po_id: targetId,
              p_actor_user_id: auth.userId
            });
            if (error) throw mapPostgresError(error);
          } else {
            const { data: po } = await adminClient.from("purchase_orders").select("*").eq("id", targetId).maybeSingle();
            if (!po) throw new AppError("NOT_FOUND");
            if (po.created_by === auth.userId) throw new AppError("SELF_APPROVAL_FORBIDDEN");
            if (po.status !== "SUBMITTED" && po.status !== "DRAFT") {
              throw new AppError("CONFLICT_DUPLICATE", { message: "PO already processed." });
            }
            const { error } = await adminClient.from("purchase_orders").update({
              status: "REJECTED",
              rejected_by: auth.userId,
              rejected_at: (/* @__PURE__ */ new Date()).toISOString(),
              rejection_reason: body.reason || "Rejected via Notification Center",
              notes: body.reason || po.notes
            }).eq("id", targetId);
            if (error) throw mapPostgresError(error);
          }
          await writePhase3Audit({
            actorUserId: auth.userId,
            action: "PURCHASE",
            module: "purchasing",
            recordId: targetId,
            afterValue: { decision: body.decision, via: "notification_center" }
          });
        } else if (notif.entity_type === "STOCK_ADJUSTMENT") {
          if (!perms.has("inventory.approve")) throw new AppError("AUTH_FORBIDDEN");
          if (body.decision === "APPROVE") {
            await approveStockAdjustmentById({
              adjustmentId: targetId,
              approverUserId: auth.userId,
              via: "notification_center"
            });
          } else {
            const { data: adj } = await adminClient.from("stock_adjustments").select("*").eq("id", targetId).maybeSingle();
            if (!adj) throw new AppError("NOT_FOUND");
            if (adj.requested_by === auth.userId) throw new AppError("SELF_APPROVAL_FORBIDDEN");
            if (adj.status !== "PENDING_APPROVAL") {
              throw new AppError("CONFLICT_DUPLICATE", { message: "Stock adjustment already processed." });
            }
            const { error } = await adminClient.from("stock_adjustments").update({
              status: "REJECTED",
              rejected_by: auth.userId,
              rejected_at: (/* @__PURE__ */ new Date()).toISOString(),
              rejection_reason: body.reason || "Rejected via Notification Center"
            }).eq("id", targetId);
            if (error) throw mapPostgresError(error);
            await writePhase3Audit({
              actorUserId: auth.userId,
              action: "STOCK_ADJUSTMENT",
              module: "inventory",
              recordId: targetId,
              afterValue: { decision: body.decision, via: "notification_center" }
            });
          }
        } else {
          throw new AppError("VALIDATION_FAILED", { message: "Unsupported workflow notification type." });
        }
        const nextStatus = body.decision === "APPROVE" ? "APPROVED" : "REJECTED";
        const { data: updated, error: updErr } = await adminClient.from("notifications").update({
          action_status: nextStatus,
          actioned_by: auth.userId,
          actioned_at: (/* @__PURE__ */ new Date()).toISOString(),
          is_read: true,
          read_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).select("*").single();
        if (updErr) throw mapPostgresError(updErr);
        res.json({ ok: true, notification: mapNotificationRow(updated) });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/search",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
        const scope = typeof req.query.scope === "string" ? req.query.scope.trim().toUpperCase() : "ALL";
        const recordHistory = req.query.saveHistory !== "false" && q.length >= 2;
        if (!q) {
          res.json({ ok: true, results: [] });
          return;
        }
        const term = q.toLowerCase();
        const perms = new Set(auth.effectivePermissions);
        const adminClient = createServerAdminSupabaseClient();
        const results = [];
        if ((scope === "ALL" || scope === "PRODUCTS") && perms.has("products.view")) {
          const [{ data: prods }, { data: vars }] = await Promise.all([
            adminClient.from("products").select("id, sku, barcode, name_en, name_km").limit(300),
            adminClient.from("product_variants").select("id, product_id, sku").limit(500)
          ]);
          for (const p of prods ?? []) {
            if (p.sku.toLowerCase().includes(term) || (p.barcode ?? "").toLowerCase().includes(term) || p.name_en.toLowerCase().includes(term) || p.name_km.toLowerCase().includes(term)) {
              results.push({
                category: "PRODUCT",
                id: p.id,
                code: p.sku,
                titleEn: p.name_en,
                titleKm: p.name_km,
                subtitle: p.barcode ? `Barcode: ${p.barcode}` : "Product"
              });
            }
          }
          for (const v of vars ?? []) {
            if (v.sku.toLowerCase().includes(term)) {
              results.push({
                category: "VARIANT",
                id: v.id,
                code: v.sku,
                titleEn: `Variant ${v.sku}`,
                titleKm: `Variant ${v.sku}`,
                subtitle: "SKU Variant"
              });
            }
          }
        }
        if ((scope === "ALL" || scope === "CUSTOMERS") && perms.has("pos.access")) {
          const { data: custs } = await adminClient.from("customers").select("id, customer_code, name_en, name_km, phone").limit(300);
          for (const c of custs ?? []) {
            if (c.customer_code.toLowerCase().includes(term) || c.name_en.toLowerCase().includes(term) || c.name_km.toLowerCase().includes(term) || (c.phone ?? "").toLowerCase().includes(term)) {
              results.push({
                category: "CUSTOMER",
                id: c.id,
                code: c.customer_code,
                titleEn: c.name_en,
                titleKm: c.name_km,
                subtitle: c.phone ?? "Customer"
              });
            }
          }
        }
        if ((scope === "ALL" || scope === "SUPPLIERS") && perms.has("purchases.view")) {
          const { data: sups } = await adminClient.from("suppliers").select("id, code, name_en, name_km, phone").limit(300);
          for (const s of sups ?? []) {
            if (s.code.toLowerCase().includes(term) || s.name_en.toLowerCase().includes(term) || s.name_km.toLowerCase().includes(term) || (s.phone ?? "").toLowerCase().includes(term)) {
              results.push({
                category: "SUPPLIER",
                id: s.id,
                code: s.code,
                titleEn: s.name_en,
                titleKm: s.name_km,
                subtitle: s.phone ?? "Supplier"
              });
            }
          }
        }
        if ((scope === "ALL" || scope === "SALES" || scope === "DOCUMENTS") && perms.has("pos.access")) {
          const { data: sales } = await adminClient.from("sales").select("id, invoice_number, seller_name_snapshot, total_usd, status").order("created_at", { ascending: false }).limit(300);
          for (const s of sales ?? []) {
            if (s.invoice_number.toLowerCase().includes(term)) {
              results.push({
                category: "SALE_INVOICE",
                id: s.id,
                code: s.invoice_number,
                titleEn: `Invoice ${s.invoice_number} ($${Number(s.total_usd).toFixed(2)})`,
                titleKm: `\u179C\u17B7\u1780\u17D2\u1780\u1799\u1794\u178F\u17D2\u179A ${s.invoice_number} ($${Number(s.total_usd).toFixed(2)})`,
                subtitle: `${s.status} \xB7 ${s.seller_name_snapshot ?? "Staff"}`
              });
            }
          }
        }
        if ((scope === "ALL" || scope === "PURCHASES" || scope === "DOCUMENTS") && perms.has("purchases.view")) {
          const { data: pos } = await adminClient.from("purchase_orders").select("id, po_number, subtotal_usd, status").order("created_at", { ascending: false }).limit(300);
          for (const po of pos ?? []) {
            if (po.po_number.toLowerCase().includes(term)) {
              results.push({
                category: "PURCHASE_ORDER",
                id: po.id,
                code: po.po_number,
                titleEn: `PO ${po.po_number} ($${Number(po.subtotal_usd).toFixed(2)})`,
                titleKm: `PO ${po.po_number} ($${Number(po.subtotal_usd).toFixed(2)})`,
                subtitle: po.status
              });
            }
          }
        }
        if ((scope === "ALL" || scope === "DOCUMENTS") && (perms.has("expenses.create") || perms.has("expenses.approve"))) {
          const { data: exps } = await adminClient.from("expenses").select("id, expense_number, title_en, title_km, amount_usd, status").order("created_at", { ascending: false }).limit(200);
          for (const ex of exps ?? []) {
            if (ex.expense_number.toLowerCase().includes(term) || ex.title_en.toLowerCase().includes(term) || ex.title_km.toLowerCase().includes(term)) {
              results.push({
                category: "EXPENSE",
                id: ex.id,
                code: ex.expense_number,
                titleEn: `${ex.expense_number} \u2014 ${ex.title_en}`,
                titleKm: `${ex.expense_number} \u2014 ${ex.title_km}`,
                subtitle: `${ex.status} \xB7 $${Number(ex.amount_usd).toFixed(2)}`
              });
            }
          }
        }
        if (recordHistory) {
          await adminClient.from("search_history").insert({
            user_id: auth.userId,
            query_text: q,
            entity_scope: scope,
            result_count: results.length
          });
        }
        res.json({ ok: true, results: results.slice(0, 80) });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/search/history",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: history }, { data: saved }] = await Promise.all([
          adminClient.from("search_history").select("*").eq("user_id", auth.userId).order("created_at", { ascending: false }).limit(25),
          adminClient.from("saved_search_filters").select("*").eq("user_id", auth.userId).order("created_at", { ascending: false })
        ]);
        res.json({ ok: true, history: history ?? [], savedFilters: saved ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.delete(
    "/search/history",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        await adminClient.from("search_history").delete().eq("user_id", req.auth.userId);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/search/saved-filters",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(savedSearchFilterCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("saved_search_filters").upsert(
          {
            user_id: req.auth.userId,
            filter_name: body.filterName,
            query_text: body.queryText,
            entity_scope: body.entityScope,
            filters: body.filters
          },
          { onConflict: "user_id,filter_name" }
        ).select("*").single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, savedFilter: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.delete(
    "/search/saved-filters/:id",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        await adminClient.from("saved_search_filters").delete().eq("id", id).eq("user_id", req.auth.userId);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/files/settings",
    requireAuthAndPermission(),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("file_storage_settings").select("*").eq("id", 1).maybeSingle();
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          settings: data ? {
            privateBucketName: data.private_bucket_name,
            allowedMimeTypes: data.allowed_mime_types,
            maxFileSizeBytes: Number(data.max_file_size_bytes),
            uploadPermission: data.upload_permission,
            viewPermission: data.view_permission,
            downloadPermission: data.download_permission,
            signedUrlTtlSeconds: Number(data.signed_url_ttl_seconds)
          } : {
            privateBucketName: "retailpro-private",
            allowedMimeTypes: ["image/jpeg", "image/png", "image/webp", "application/pdf"],
            maxFileSizeBytes: 5242880,
            uploadPermission: "products.edit",
            viewPermission: "products.view",
            downloadPermission: "reports.export",
            signedUrlTtlSeconds: 300
          }
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/files/settings",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(storageSettingsUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("file_storage_settings").upsert(
          {
            id: 1,
            private_bucket_name: "retailpro-private",
            allowed_mime_types: body.allowedMimeTypes,
            max_file_size_bytes: body.maxFileSizeBytes,
            upload_permission: body.uploadPermission,
            view_permission: body.viewPermission,
            download_permission: body.downloadPermission,
            signed_url_ttl_seconds: body.signedUrlTtlSeconds,
            updated_by: req.auth.userId,
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          },
          { onConflict: "id" }
        ).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: req.auth.userId,
          action: "SETTINGS_CHANGE",
          module: "storage",
          recordId: "file_storage_settings",
          afterValue: body
        });
        res.json({ ok: true, settings: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/files",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adminClient = createServerAdminSupabaseClient();
        const { data: policy } = await adminClient.from("file_storage_settings").select("view_permission").eq("id", 1).maybeSingle();
        const requiredPerm = policy?.view_permission ?? "products.view";
        if (!auth.effectivePermissions.includes(requiredPerm) && !auth.effectivePermissions.includes("settings.manage")) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const { data, error } = await adminClient.from("file_metadata").select("*").is("deleted_at", null).order("created_at", { ascending: false }).limit(100);
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          files: (data ?? []).map((f) => ({
            id: f.id,
            bucketName: f.bucket_name,
            storagePath: f.storage_path,
            originalFilename: f.original_filename,
            mimeType: f.mime_type,
            sizeBytes: Number(f.size_bytes),
            entityType: f.entity_type,
            entityId: f.entity_id,
            notes: f.notes ?? null,
            isPrivate: f.is_private,
            uploadedBy: f.uploaded_by,
            createdAt: f.created_at
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  const DEFAULT_ALLOWED_MIMES = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/pdf"
  ];
  async function loadUploadPolicyAndAuthorize(req) {
    const auth = req.auth;
    const adminClient = createServerAdminSupabaseClient();
    const { data: policy } = await adminClient.from("file_storage_settings").select("*").eq("id", 1).maybeSingle();
    const uploadPerm = policy?.upload_permission ?? "products.edit";
    if (!auth.effectivePermissions.includes(uploadPerm) && !auth.effectivePermissions.includes("settings.manage")) {
      throw new AppError("AUTH_FORBIDDEN");
    }
    const allowedMimeTypes = policy?.allowed_mime_types ?? DEFAULT_ALLOWED_MIMES;
    const maxFileSizeBytes = Number(policy?.max_file_size_bytes ?? 5242880);
    const bucketName = policy?.private_bucket_name ?? "retailpro-private";
    return { auth, adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName };
  }
  async function ensurePrivateStorageBucket(adminClient, bucketName) {
    const { data: buckets } = await adminClient.storage.listBuckets();
    if (!buckets?.some((b) => b.name === bucketName)) {
      await adminClient.storage.createBucket(bucketName, { public: false });
    }
  }
  router.post(
    "/files/signed-upload-url",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(fileSignedUploadUrlSchema, req.body);
        const { adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName } = await loadUploadPolicyAndAuthorize(req);
        const policyCheck = validateFileUploadPolicy({
          mimeType: body.mimeType,
          sizeBytes: body.sizeBytes,
          allowedMimeTypes,
          maxFileSizeBytes
        });
        if (!policyCheck.ok) {
          throw new AppError(policyCheck.reason ?? "VALIDATION_FAILED");
        }
        await ensurePrivateStorageBucket(adminClient, bucketName);
        const safeName = sanitizeStorageFilename(body.originalFilename);
        const storagePath = `${body.entityType.toLowerCase()}/${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}/${crypto2.randomUUID()}-${safeName}`;
        const { data: signed, error: signedErr } = await adminClient.storage.from(bucketName).createSignedUploadUrl(storagePath);
        if (signedErr || !signed?.signedUrl || !signed?.token) {
          throw new AppError("INTERNAL_ERROR", {
            message: signedErr?.message ?? "Signed upload URL generation failed.",
            cause: signedErr
          });
        }
        res.json({
          ok: true,
          bucketName,
          storagePath: signed.path || storagePath,
          token: signed.token,
          signedUrl: signed.signedUrl,
          originalFilename: safeName
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/files/confirm-upload",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(fileConfirmUploadSchema, req.body);
        const { auth, adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName } = await loadUploadPolicyAndAuthorize(req);
        const expectedPrefix = `${body.entityType.toLowerCase()}/`;
        if (!body.storagePath.startsWith(expectedPrefix) || body.storagePath.includes("..") || body.storagePath.includes("\\") || body.storagePath.startsWith("/")) {
          throw new AppError("VALIDATION_FAILED", {
            message: "Invalid storage object path."
          });
        }
        const { data: downloadedBlob, error: downloadErr } = await adminClient.storage.from(bucketName).download(body.storagePath);
        if (downloadErr || !downloadedBlob) {
          throw new AppError("NOT_FOUND", {
            message: downloadErr?.message ?? "Uploaded file object was not found in storage."
          });
        }
        const fileBuffer = Buffer.from(await downloadedBlob.arrayBuffer());
        const contentCheck = validateUploadedFileContent({
          buffer: fileBuffer,
          declaredMimeType: body.mimeType,
          allowedMimeTypes,
          maxFileSizeBytes
        });
        if (!contentCheck.ok || !contentCheck.detectedMimeType) {
          await adminClient.storage.from(bucketName).remove([body.storagePath]);
          throw new AppError(contentCheck.reason ?? "FILE_TYPE_NOT_ALLOWED");
        }
        const safeName = sanitizeStorageFilename(body.originalFilename);
        const { data: meta, error: metaErr } = await adminClient.from("file_metadata").insert({
          bucket_name: bucketName,
          storage_path: body.storagePath,
          original_filename: safeName,
          mime_type: contentCheck.detectedMimeType,
          size_bytes: fileBuffer.byteLength,
          entity_type: body.entityType,
          entity_id: body.entityId || null,
          notes: body.notes || null,
          is_private: true,
          uploaded_by: auth.userId
        }).select("*").single();
        if (metaErr || !meta) {
          await adminClient.storage.from(bucketName).remove([body.storagePath]);
          throw mapPostgresError(metaErr);
        }
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "FILE_UPLOAD",
          module: "storage",
          recordId: meta.id,
          afterValue: {
            filename: safeName,
            mimeType: contentCheck.detectedMimeType,
            sizeBytes: fileBuffer.byteLength,
            entityType: body.entityType,
            signedDirectUpload: true
          }
        });
        res.status(201).json({ ok: true, file: meta });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/files/upload",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(fileUploadPayloadSchema, req.body);
        const { auth, adminClient, allowedMimeTypes, maxFileSizeBytes, bucketName } = await loadUploadPolicyAndAuthorize(req);
        const cleanBase64 = body.base64Content.includes(",") ? body.base64Content.split(",")[1] ?? "" : body.base64Content;
        const fileBuffer = Buffer.from(cleanBase64, "base64");
        const contentCheck = validateUploadedFileContent({
          buffer: fileBuffer,
          declaredMimeType: body.mimeType,
          allowedMimeTypes,
          maxFileSizeBytes
        });
        if (!contentCheck.ok || !contentCheck.detectedMimeType) {
          throw new AppError(contentCheck.reason ?? "VALIDATION_FAILED");
        }
        await ensurePrivateStorageBucket(adminClient, bucketName);
        const safeName = sanitizeStorageFilename(body.originalFilename);
        const storagePath = `${body.entityType.toLowerCase()}/${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}/${crypto2.randomUUID()}-${safeName}`;
        const { error: uploadErr } = await adminClient.storage.from(bucketName).upload(storagePath, fileBuffer, {
          contentType: contentCheck.detectedMimeType,
          upsert: false
        });
        if (uploadErr) {
          throw new AppError("INTERNAL_ERROR", { message: uploadErr.message, cause: uploadErr });
        }
        const { data: meta, error: metaErr } = await adminClient.from("file_metadata").insert({
          bucket_name: bucketName,
          storage_path: storagePath,
          original_filename: safeName,
          mime_type: contentCheck.detectedMimeType,
          size_bytes: fileBuffer.byteLength,
          entity_type: body.entityType,
          entity_id: body.entityId || null,
          notes: body.notes || null,
          is_private: true,
          uploaded_by: auth.userId
        }).select("*").single();
        if (metaErr || !meta) throw mapPostgresError(metaErr);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "FILE_UPLOAD",
          module: "storage",
          recordId: meta.id,
          afterValue: {
            filename: safeName,
            mimeType: contentCheck.detectedMimeType,
            sizeBytes: fileBuffer.byteLength,
            entityType: body.entityType
          }
        });
        res.status(201).json({ ok: true, file: meta });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/files/:id/signed-url",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: file }, { data: policy }] = await Promise.all([
          adminClient.from("file_metadata").select("*").eq("id", id).is("deleted_at", null).maybeSingle(),
          adminClient.from("file_storage_settings").select("*").eq("id", 1).maybeSingle()
        ]);
        if (!file) throw new AppError("NOT_FOUND");
        const viewPerm = policy?.view_permission ?? "products.view";
        const downloadPerm = policy?.download_permission ?? "reports.export";
        if (!auth.effectivePermissions.includes(viewPerm) && !auth.effectivePermissions.includes(downloadPerm) && !auth.effectivePermissions.includes("settings.manage")) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const ttl = Number(policy?.signed_url_ttl_seconds ?? 300);
        const { data: signed, error } = await adminClient.storage.from(file.bucket_name).createSignedUrl(file.storage_path, ttl);
        if (error || !signed?.signedUrl) {
          throw new AppError("INTERNAL_ERROR", { message: error?.message ?? "Signed URL generation failed." });
        }
        res.json({ ok: true, signedUrl: signed.signedUrl, expiresInSeconds: ttl });
      } catch (err) {
        next(err);
      }
    }
  );
  router.delete(
    "/files/:id",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from("file_metadata").select("*").eq("id", id).maybeSingle();
        if (!existing) throw new AppError("NOT_FOUND");
        await adminClient.storage.from(existing.bucket_name).remove([existing.storage_path]);
        await adminClient.from("file_metadata").update({ deleted_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", id);
        await writePhase3Audit({
          actorUserId: req.auth.userId,
          action: "SOFT_DELETE",
          module: "storage",
          recordId: id,
          beforeValue: { filename: existing.original_filename, storagePath: existing.storage_path }
        });
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/settings/system",
    requireAuthAndPermission(),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("system_settings").select("*").eq("id", 1).single();
        if (error || !data) throw mapPostgresError(error);
        res.json({
          ok: true,
          settings: {
            id: data.id,
            storeNameEn: data.store_name_en,
            storeNameKm: data.store_name_km,
            storePhone: data.store_phone,
            storeEmail: data.store_email,
            storeAddressEn: data.store_address_en,
            storeAddressKm: data.store_address_km,
            logoFileId: data.logo_file_id,
            defaultLocale: data.default_locale,
            defaultCurrency: data.default_currency,
            functionalCurrency: data.functional_currency,
            exchangeRateUsdToKhr: Number(data.exchange_rate_usd_to_khr),
            defaultTheme: data.default_theme,
            brandPrimaryHex: data.brand_primary_hex,
            receiptPaperWidthMm: data.receipt_paper_width_mm,
            receiptHeaderEn: data.receipt_header_en,
            receiptHeaderKm: data.receipt_header_km,
            receiptFooterEn: data.receipt_footer_en,
            receiptFooterKm: data.receipt_footer_km,
            receiptShowLogo: data.receipt_show_logo ?? true,
            receiptShowCustomer: data.receipt_show_customer ?? true,
            receiptShowSeller: data.receipt_show_seller ?? true,
            receiptDefaultLocale: data.receipt_default_locale ?? "km"
          }
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/settings/system",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(systemSettingsUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from("system_settings").select("*").eq("id", 1).single();
        const { data, error } = await adminClient.from("system_settings").update({
          store_name_en: body.storeNameEn,
          store_name_km: body.storeNameKm,
          store_phone: body.storePhone || null,
          store_email: body.storeEmail || null,
          store_address_en: body.storeAddressEn || null,
          store_address_km: body.storeAddressKm || null,
          logo_file_id: body.logoFileId || null,
          default_locale: body.defaultLocale,
          default_currency: body.defaultCurrency,
          exchange_rate_usd_to_khr: body.exchangeRateUsdToKhr,
          default_theme: body.defaultTheme,
          brand_primary_hex: body.brandPrimaryHex,
          receipt_paper_width_mm: body.receiptPaperWidthMm,
          receipt_header_en: body.receiptHeaderEn || null,
          receipt_header_km: body.receiptHeaderKm || null,
          receipt_footer_en: body.receiptFooterEn || null,
          receipt_footer_km: body.receiptFooterKm || null,
          receipt_show_logo: body.receiptShowLogo,
          receipt_show_customer: body.receiptShowCustomer,
          receipt_show_seller: body.receiptShowSeller,
          receipt_default_locale: body.receiptDefaultLocale,
          updated_by: req.auth.userId
        }).eq("id", 1).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        const fxChanged = Number(before?.exchange_rate_usd_to_khr ?? 0) !== body.exchangeRateUsdToKhr;
        if (fxChanged) {
          await writePhase3Audit({
            actorUserId: req.auth.userId,
            action: "FX_CHANGE",
            module: "settings",
            recordId: "exchange_rate",
            beforeValue: { exchangeRateUsdToKhr: before?.exchange_rate_usd_to_khr },
            afterValue: { exchangeRateUsdToKhr: body.exchangeRateUsdToKhr }
          });
        }
        await writePhase3Audit({
          actorUserId: req.auth.userId,
          action: "SETTINGS_CHANGE",
          module: "settings",
          recordId: "system_settings",
          beforeValue: before,
          afterValue: data
        });
        res.json({ ok: true, settings: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/document-sequences",
    requireAuthAndPermission("settings.manage"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("document_sequences").select("*").order("sequence_year", { ascending: false }).order("document_type", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          sequences: (data ?? []).map((row) => {
            const seq = {
              id: row.id,
              documentType: row.document_type,
              prefix: row.prefix,
              sequenceYear: Number(row.sequence_year),
              startingNumber: Number(row.starting_number),
              currentNumber: Number(row.current_number),
              digitLength: Number(row.digit_length),
              annualReset: Boolean(row.annual_reset)
            };
            return {
              ...seq,
              nextPreview: formatDocumentSequencePreview(seq)
            };
          })
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/document-sequences/:id",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(documentSequenceUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from("document_sequences").select("*").eq("id", id).maybeSingle();
        if (!existing) throw new AppError("NOT_FOUND");
        if (body.startingNumber <= Number(existing.current_number)) {
          const safeCurrent = Number(existing.current_number);
          if (body.startingNumber < 1) throw new AppError("VALIDATION_FAILED");
          if (safeCurrent > 0 && body.startingNumber <= safeCurrent) {
          }
        }
        const { data, error } = await adminClient.from("document_sequences").update({
          prefix: body.prefix.toUpperCase(),
          starting_number: body.startingNumber,
          digit_length: body.digitLength,
          annual_reset: body.annualReset,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: req.auth.userId,
          action: "SETTINGS_CHANGE",
          module: "documents",
          recordId: id,
          beforeValue: existing,
          afterValue: data
        });
        res.json({ ok: true, sequence: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/backups",
    requireAuthAndPermission("backups.manage"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: schedule }, { data: records, error: recErr }, { data: restores, error: resErr }] = await Promise.all([
          adminClient.from("backup_schedules").select("*").eq("id", 1).maybeSingle(),
          adminClient.from("backup_records").select("id, backup_code, backup_scope, trigger_type, status, checksum_sha256, schema_version, size_bytes, record_counts, error_message, expires_at, created_at").order("created_at", { ascending: false }).limit(50),
          adminClient.from("restore_history").select("*").order("created_at", { ascending: false }).limit(30)
        ]);
        if (recErr) throw mapPostgresError(recErr);
        if (resErr) throw mapPostgresError(resErr);
        res.json({
          ok: true,
          schedule: schedule ? {
            autoEnabled: schedule.auto_enabled,
            frequency: schedule.frequency,
            retentionDays: Number(schedule.retention_days),
            includeStorageManifest: schedule.include_storage_manifest,
            lastRunAt: schedule.last_run_at
          } : {
            autoEnabled: false,
            frequency: "DAILY",
            retentionDays: 30,
            includeStorageManifest: true,
            lastRunAt: null
          },
          backups: (records ?? []).map((r) => ({
            id: r.id,
            backupCode: r.backup_code,
            backupScope: r.backup_scope,
            triggerType: r.trigger_type,
            status: r.status,
            checksumSha256: r.checksum_sha256,
            schemaVersion: r.schema_version,
            sizeBytes: Number(r.size_bytes),
            recordCounts: r.record_counts ?? {},
            errorMessage: r.error_message,
            expiresAt: r.expires_at,
            createdAt: r.created_at
          })),
          restores: (restores ?? []).map((rh) => ({
            id: rh.id,
            backupId: rh.backup_id,
            preRestoreBackupId: rh.pre_restore_backup_id,
            validationPassed: rh.validation_passed,
            compatibilityChecked: rh.compatibility_checked,
            adminConfirmed: rh.admin_confirmed,
            status: rh.status,
            summary: rh.summary ?? {},
            errorMessage: rh.error_message,
            restoredBy: rh.restored_by,
            createdAt: rh.created_at
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/backups/schedule",
    requireAuthAndPermission("backups.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(backupScheduleUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("backup_schedules").upsert(
          {
            id: 1,
            auto_enabled: body.autoEnabled,
            frequency: body.frequency,
            retention_days: body.retentionDays,
            include_storage_manifest: body.includeStorageManifest,
            updated_by: req.auth.userId,
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          },
          { onConflict: "id" }
        ).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: req.auth.userId,
          action: "SETTINGS_CHANGE",
          module: "backups",
          recordId: "backup_schedules",
          afterValue: body
        });
        res.json({ ok: true, schedule: data });
      } catch (err) {
        next(err);
      }
    }
  );
  async function executeBackupSnapshot(params) {
    const adminClient = createServerAdminSupabaseClient();
    const { data: codeData, error: codeErr } = await adminClient.rpc("next_backup_code", {
      p_prefix: params.scope === "DATABASE" ? "DBKP" : "SBKP"
    });
    if (codeErr || !codeData) throw mapPostgresError(codeErr);
    const backupCode = String(codeData);
    const { data: schedule } = await adminClient.from("backup_schedules").select("retention_days").eq("id", 1).maybeSingle();
    const retentionDays = Number(schedule?.retention_days ?? 30);
    const expiresAt = new Date(Date.now() + retentionDays * 864e5).toISOString();
    let snapshotPayload = {};
    let recordCounts = {};
    if (params.scope === "DATABASE") {
      const [
        { data: settings },
        { data: sequences },
        { data: layouts },
        { data: products },
        { data: customers },
        { data: suppliers },
        { data: sales },
        { data: expenses },
        { data: journals }
      ] = await Promise.all([
        adminClient.from("system_settings").select("*").eq("id", 1),
        adminClient.from("document_sequences").select("*"),
        adminClient.from("dashboard_layouts").select("*"),
        adminClient.from("products").select("id, sku, name_en, name_km, is_active"),
        adminClient.from("customers").select("id, customer_code, name_en, outstanding_balance_usd"),
        adminClient.from("suppliers").select("id, code, name_en"),
        adminClient.from("sales").select("id, invoice_number, total_usd, status").limit(500),
        adminClient.from("expenses").select("id, expense_number, amount_usd, status").limit(500),
        adminClient.from("journal_entries").select("id, entry_number, total_debit_usd, total_credit_usd").limit(500)
      ]);
      snapshotPayload = {
        schemaVersion: "phase-7",
        capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
        system_settings: settings ?? [],
        document_sequences: sequences ?? [],
        dashboard_layouts: layouts ?? [],
        catalog_summary: products ?? [],
        customers_summary: customers ?? [],
        suppliers_summary: suppliers ?? []
      };
      recordCounts = {
        system_settings: settings?.length ?? 0,
        document_sequences: sequences?.length ?? 0,
        dashboard_layouts: layouts?.length ?? 0,
        products: products?.length ?? 0,
        customers: customers?.length ?? 0,
        suppliers: suppliers?.length ?? 0,
        sales: sales?.length ?? 0,
        expenses: expenses?.length ?? 0,
        journal_entries: journals?.length ?? 0
      };
    } else {
      const [{ data: files }, { data: policy }] = await Promise.all([
        adminClient.from("file_metadata").select("*").is("deleted_at", null),
        adminClient.from("file_storage_settings").select("*").eq("id", 1)
      ]);
      snapshotPayload = {
        schemaVersion: "phase-7",
        capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
        file_storage_settings: policy ?? [],
        files_manifest: files ?? []
      };
      recordCounts = {
        files: files?.length ?? 0
      };
    }
    const serialized = JSON.stringify(snapshotPayload);
    const checksum = computeSha256Hex(snapshotPayload);
    const sizeBytes = Buffer.byteLength(serialized, "utf8");
    const { data: created, error } = await adminClient.from("backup_records").insert({
      backup_code: backupCode,
      backup_scope: params.scope,
      trigger_type: params.triggerType,
      status: "COMPLETED",
      checksum_sha256: checksum,
      schema_version: "phase-7",
      size_bytes: sizeBytes,
      record_counts: recordCounts,
      snapshot_payload: snapshotPayload,
      expires_at: expiresAt,
      created_by: params.actorUserId
    }).select("*").single();
    if (error || !created) throw mapPostgresError(error);
    return created;
  }
  router.post(
    "/backups/manual",
    requireAuthAndPermission("backups.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(backupCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        try {
          const created = await executeBackupSnapshot({
            scope: body.backupScope,
            triggerType: body.triggerType,
            actorUserId: auth.userId
          });
          await adminClient.from("notifications").insert({
            target_permission: "backups.manage",
            notification_type: "BACKUP_SUCCESS",
            priority: "NORMAL",
            group_key: "BACKUPS",
            title_en: `Backup Completed: ${created.backup_code}`,
            title_km: `\u1794\u1798\u17D2\u179A\u17BB\u1784\u1791\u17BB\u1780\u1787\u17C4\u1782\u1787\u17D0\u1799\u17D6 ${created.backup_code}`,
            body_en: `${body.backupScope} snapshot (${created.size_bytes} bytes) verified.`,
            body_km: `\u17AF\u1780\u179F\u17B6\u179A\u1794\u1798\u17D2\u179A\u17BB\u1784\u1791\u17BB\u1780 ${body.backupScope} (${created.size_bytes} bytes) \u1794\u17B6\u1793\u1794\u1784\u17D2\u1780\u17BE\u178F\u1787\u17C4\u1782\u1787\u17D0\u1799\u17D4`,
            entity_type: "BACKUP",
            entity_id: created.id
          });
          await writePhase3Audit({
            actorUserId: auth.userId,
            action: "BACKUP_CREATE",
            module: "backups",
            recordId: created.id,
            afterValue: { backupCode: created.backup_code, scope: body.backupScope, checksum: created.checksum_sha256 }
          });
          res.status(201).json({ ok: true, backup: created });
        } catch (innerErr) {
          await adminClient.from("notifications").insert({
            target_permission: "backups.manage",
            notification_type: "BACKUP_FAILURE",
            priority: "CRITICAL",
            group_key: "BACKUPS",
            title_en: `Backup Failed (${body.backupScope})`,
            title_km: `\u1794\u1798\u17D2\u179A\u17BB\u1784\u1791\u17BB\u1780\u1794\u179A\u17B6\u1787\u17D0\u1799 (${body.backupScope})`,
            body_en: innerErr instanceof Error ? innerErr.message : "Backup execution failed.",
            body_km: "\u1780\u17B6\u179A\u1794\u1784\u17D2\u1780\u17BE\u178F\u17AF\u1780\u179F\u17B6\u179A\u1794\u1798\u17D2\u179A\u17BB\u1784\u1791\u17BB\u1780\u1798\u17B7\u1793\u1787\u17C4\u1782\u1787\u17D0\u1799\u1791\u17C1\u17D4"
          });
          throw innerErr;
        }
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/backups/:id/download",
    requireAuthAndPermission("backups.manage"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("backup_records").select("*").eq("id", id).maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${data.backup_code}.json"`
        );
        res.send(
          JSON.stringify(
            {
              backupCode: data.backup_code,
              backupScope: data.backup_scope,
              checksumSha256: data.checksum_sha256,
              schemaVersion: data.schema_version,
              createdAt: data.created_at,
              snapshotPayload: data.snapshot_payload
            },
            null,
            2
          )
        );
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/backups/:id/restore",
    requireAuthAndPermission("backups.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        parseWithAppError(backupRestoreSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: backup } = await adminClient.from("backup_records").select("*").eq("id", id).maybeSingle();
        if (!backup) throw new AppError("NOT_FOUND");
        const validation = validateBackupForRestore({
          status: backup.status,
          checksumSha256: backup.checksum_sha256,
          schemaVersion: backup.schema_version,
          snapshotPayload: backup.snapshot_payload
        });
        if (!validation.ok) {
          await adminClient.from("restore_history").insert({
            backup_id: backup.id,
            validation_passed: false,
            compatibility_checked: false,
            admin_confirmed: true,
            status: "REJECTED",
            error_message: validation.reason,
            restored_by: auth.userId
          });
          throw new AppError("BACKUP_INVALID", { message: validation.reason });
        }
        const preRestore = await executeBackupSnapshot({
          scope: backup.backup_scope,
          triggerType: "PRE_RESTORE",
          actorUserId: auth.userId
        });
        const payload = backup.snapshot_payload;
        const restoredSections = [];
        if (backup.backup_scope === "DATABASE") {
          const settingsList = Array.isArray(payload.system_settings) ? payload.system_settings : [];
          const snapSetting = settingsList[0];
          if (snapSetting) {
            await adminClient.from("system_settings").update({
              store_name_en: snapSetting.store_name_en,
              store_name_km: snapSetting.store_name_km,
              store_phone: snapSetting.store_phone ?? null,
              store_email: snapSetting.store_email ?? null,
              store_address_en: snapSetting.store_address_en ?? null,
              store_address_km: snapSetting.store_address_km ?? null,
              brand_primary_hex: snapSetting.brand_primary_hex ?? "#0F766E",
              receipt_paper_width_mm: snapSetting.receipt_paper_width_mm ?? 80,
              receipt_header_en: snapSetting.receipt_header_en ?? null,
              receipt_header_km: snapSetting.receipt_header_km ?? null,
              receipt_footer_en: snapSetting.receipt_footer_en ?? null,
              receipt_footer_km: snapSetting.receipt_footer_km ?? null,
              updated_by: auth.userId
            }).eq("id", 1);
            restoredSections.push("system_settings");
          }
        } else {
          const policyList = Array.isArray(payload.file_storage_settings) ? payload.file_storage_settings : [];
          const snapPolicy = policyList[0];
          if (snapPolicy) {
            await adminClient.from("file_storage_settings").update({
              allowed_mime_types: snapPolicy.allowed_mime_types,
              max_file_size_bytes: snapPolicy.max_file_size_bytes,
              signed_url_ttl_seconds: snapPolicy.signed_url_ttl_seconds,
              updated_by: auth.userId
            }).eq("id", 1);
            restoredSections.push("file_storage_settings");
          }
        }
        const { data: restoreLog, error: rhErr } = await adminClient.from("restore_history").insert({
          backup_id: backup.id,
          pre_restore_backup_id: preRestore.id,
          validation_passed: true,
          compatibility_checked: true,
          admin_confirmed: true,
          status: "COMPLETED",
          summary: { restoredSections, backupCode: backup.backup_code, preRestoreCode: preRestore.backup_code },
          restored_by: auth.userId
        }).select("*").single();
        if (rhErr) throw mapPostgresError(rhErr);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "BACKUP_RESTORE",
          module: "backups",
          recordId: backup.id,
          afterValue: {
            backupCode: backup.backup_code,
            preRestoreBackupId: preRestore.id,
            restoredSections
          }
        });
        res.json({ ok: true, restore: restoreLog, preRestoreBackup: preRestore });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/admin/reconciliation",
    requireAuthAndPermission("reports.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: journalEntries, error: jeErr },
          { data: invBalances, error: ibErr },
          { data: stockMovements, error: smErr },
          { data: salesRows, error: saleErr },
          { data: customersRows, error: custErr },
          { data: receiptsRows, error: recErr },
          { data: payAllocRows, error: paErr },
          { count: seqCount },
          { data: storagePolicy },
          { data: globalLayout },
          { count: backupCount },
          { count: roleCount }
        ] = await Promise.all([
          adminClient.from("journal_entries").select("id, entry_number, journal_lines(debit_usd, credit_usd)").order("created_at", { ascending: false }).limit(1e3),
          adminClient.from("inventory_balances").select("variant_id, location_id, stock_condition, quantity_pcs"),
          adminClient.from("stock_movements").select("variant_id, location_id, stock_condition, quantity_delta_pcs"),
          adminClient.from("sales").select("id, invoice_number, status, total_usd, paid_usd, outstanding_usd"),
          adminClient.from("customers").select("id, outstanding_balance_usd"),
          adminClient.from("purchase_receipts").select(
            "id, purchase_orders!inner(supplier_id), purchase_receipt_items(received_qty_pcs, received_unit_cost_usd)"
          ).eq("status", "CONFIRMED"),
          adminClient.from("payment_allocations").select("purchase_receipt_id, allocated_usd, payments!inner(status)").not("purchase_receipt_id", "is", null),
          adminClient.from("document_sequences").select("id", { count: "exact", head: true }),
          adminClient.from("file_storage_settings").select("id").eq("id", 1).maybeSingle(),
          adminClient.from("dashboard_layouts").select("id").eq("scope_type", "GLOBAL").maybeSingle(),
          adminClient.from("backup_records").select("id", { count: "exact", head: true }),
          adminClient.from("roles").select("id", { count: "exact", head: true })
        ]);
        if (jeErr) throw mapPostgresError(jeErr);
        if (ibErr) throw mapPostgresError(ibErr);
        if (smErr) throw mapPostgresError(smErr);
        if (saleErr) throw mapPostgresError(saleErr);
        if (custErr) throw mapPostgresError(custErr);
        if (recErr) throw mapPostgresError(recErr);
        if (paErr) throw mapPostgresError(paErr);
        const journal = evaluateJournalReconciliation(
          (journalEntries ?? []).map((je) => {
            const lines = Array.isArray(je.journal_lines) ? je.journal_lines : [];
            return {
              id: String(je.id),
              entryNumber: String(je.entry_number),
              status: "POSTED",
              lines: lines.map((l) => ({
                debitUsd: Number(l.debit_usd ?? 0),
                creditUsd: Number(l.credit_usd ?? 0)
              }))
            };
          })
        );
        const inventory = evaluateInventoryReconciliation(
          (invBalances ?? []).map((b) => ({
            variantId: String(b.variant_id),
            locationId: String(b.location_id),
            stockCondition: String(b.stock_condition),
            quantityPcs: Number(b.quantity_pcs ?? 0)
          })),
          (stockMovements ?? []).map((m) => ({
            variantId: String(m.variant_id),
            locationId: String(m.location_id),
            stockCondition: String(m.stock_condition),
            quantityDeltaPcs: Number(m.quantity_delta_pcs ?? 0)
          }))
        );
        const paidByReceipt = /* @__PURE__ */ new Map();
        for (const pa of payAllocRows ?? []) {
          const paymentRel = pa.payments;
          const pStatus = Array.isArray(paymentRel) ? paymentRel[0]?.status : paymentRel?.status;
          if (pStatus !== "POSTED" || !pa.purchase_receipt_id) continue;
          const rid = String(pa.purchase_receipt_id);
          paidByReceipt.set(rid, (paidByReceipt.get(rid) ?? 0) + Number(pa.allocated_usd ?? 0));
        }
        const payableBySupplier = /* @__PURE__ */ new Map();
        for (const rec of receiptsRows ?? []) {
          const poRel = rec.purchase_orders;
          const supId = Array.isArray(poRel) ? poRel[0]?.supplier_id : poRel?.supplier_id;
          if (!supId) continue;
          const items = Array.isArray(rec.purchase_receipt_items) ? rec.purchase_receipt_items : [];
          const total = items.reduce(
            (sum, item) => sum + Number(item.received_qty_pcs ?? 0) * Number(item.received_unit_cost_usd ?? 0),
            0
          );
          const paid = paidByReceipt.get(String(rec.id)) ?? 0;
          const out = Math.max(0, total - paid);
          payableBySupplier.set(String(supId), (payableBySupplier.get(String(supId)) ?? 0) + out);
        }
        const salesArAp = evaluateSalesArApReconciliation(
          (salesRows ?? []).map((s) => ({
            id: String(s.id),
            invoiceNumber: String(s.invoice_number),
            status: String(s.status),
            totalUsd: Number(s.total_usd ?? 0),
            paidUsd: Number(s.paid_usd ?? 0),
            outstandingUsd: Number(s.outstanding_usd ?? 0)
          })),
          (customersRows ?? []).map((c) => ({
            id: String(c.id),
            balanceUsd: Number(c.outstanding_balance_usd ?? 0)
          })),
          Array.from(payableBySupplier.entries()).map(([id, balanceUsd]) => ({
            id,
            balanceUsd
          }))
        );
        const publicCfg = resolvePublicSupabaseFromRecord(process.env);
        const serverCfg = getServerSupabaseConfigStatus();
        const readiness = evaluateDeploymentReadiness({
          supabase: {
            browserConfigured: Boolean(publicCfg.supabaseUrl && publicCfg.supabaseAnonKey),
            serverConfigured: serverCfg.urlConfigured && serverCfg.anonKeyConfigured,
            serviceRoleConfigured: serverCfg.serviceRoleConfigured,
            connected: true,
            schemaReady: true,
            phase3SchemaReady: true,
            phase4SchemaReady: true,
            phase5SchemaReady: true,
            phase6SchemaReady: true,
            phase7SchemaReady: true,
            seeded: (roleCount ?? 0) >= 4
          },
          documentSequenceCount: seqCount ?? 0,
          storagePolicyConfigured: Boolean(storagePolicy),
          defaultDashboardConfigured: Boolean(globalLayout),
          activeBackupCount: backupCount ?? 0
        });
        res.json({
          ok: true,
          checkedAt: (/* @__PURE__ */ new Date()).toISOString(),
          overallHealthy: journal.balanced && inventory.healthy && salesArAp.healthy && readiness.ready,
          journal,
          inventory,
          salesArAp,
          readiness
        });
      } catch (err) {
        next(err);
      }
    }
  );
  return router;
}

// src/modules/auth/routes.ts
import crypto4 from "crypto";
import { Router as Router2 } from "express";
import { z as z3 } from "zod";

// src/lib/http/rate-limit.ts
import crypto3 from "node:crypto";
var USERNAME_LOCKOUT_WINDOW_MS = 15 * 6e4;
var USERNAME_LOCKOUT_MAX_ATTEMPTS = 8;
var stores = /* @__PURE__ */ new Map();
var lastPruneAt = 0;
function isValidIpLiteral(value) {
  return value.length >= 3 && value.length <= 64 && /^[0-9a-fA-F:.]+$/.test(value);
}
function firstValidHeaderIp(headerVal) {
  const raw = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  const candidate = raw.split(",")[0]?.trim() ?? "";
  return isValidIpLiteral(candidate) ? candidate : null;
}
function extractClientIp(req) {
  const runningOnVercel = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
  const trustProxy = process.env.TRUST_PROXY === "true";
  if (runningOnVercel) {
    const vercelIp = firstValidHeaderIp(req.headers["x-vercel-forwarded-for"]) ?? firstValidHeaderIp(req.headers["x-real-ip"]) ?? firstValidHeaderIp(req.headers["x-forwarded-for"]);
    if (vercelIp) return vercelIp;
  } else if (trustProxy) {
    const proxyIp = firstValidHeaderIp(req.headers["x-real-ip"]) ?? firstValidHeaderIp(req.headers["x-forwarded-for"]);
    if (proxyIp) return proxyIp;
  }
  const socketIp = req.socket?.remoteAddress || req.ip || "unknown";
  return socketIp;
}
function pruneExpiredBuckets(now, windowMs) {
  if (now - lastPruneAt < 6e4) return;
  lastPruneAt = now;
  for (const store of stores.values()) {
    for (const [key, entry] of store.entries()) {
      const active = entry.timestamps.filter((ts) => now - ts < windowMs);
      if (active.length === 0) {
        store.delete(key);
      } else {
        entry.timestamps = active;
      }
    }
  }
}
function getOrCreateMemoryStore(keyPrefix) {
  let store = stores.get(keyPrefix);
  if (!store) {
    store = /* @__PURE__ */ new Map();
    stores.set(keyPrefix, store);
  }
  return store;
}
function checkMemoryBucket(params) {
  const now = Date.now();
  pruneExpiredBuckets(now, params.windowMs);
  const store = getOrCreateMemoryStore(params.keyPrefix);
  const entry = store.get(params.clientKey) ?? { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((ts) => now - ts < params.windowMs);
  if (entry.timestamps.length >= params.maxRequests) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((params.windowMs - (now - oldest)) / 1e3)
    );
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds
    };
  }
  if (params.increment) {
    entry.timestamps.push(now);
    store.set(params.clientKey, entry);
  }
  return {
    allowed: true,
    remaining: Math.max(0, params.maxRequests - entry.timestamps.length),
    retryAfterSeconds: 0
  };
}
async function tryUpstashIncrement(params) {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || process.env.VITEST === "true") return null;
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify([
        ["INCR", params.bucketKey],
        ["PEXPIRE", params.bucketKey, params.windowMs, "NX"],
        ["PTTL", params.bucketKey]
      ])
    });
    if (!res.ok) return null;
    const results = await res.json();
    const count = Number(results?.[0]?.result ?? 0);
    const pttlMs = Math.max(1e3, Number(results?.[2]?.result ?? params.windowMs));
    if (!Number.isFinite(count) || count <= 0) return null;
    return {
      allowed: count <= params.maxRequests,
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: Math.max(1, Math.ceil(pttlMs / 1e3))
    };
  } catch {
    return null;
  }
}
async function tryUpstashReadCount(params) {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || process.env.VITEST === "true") return null;
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify([
        ["GET", params.bucketKey],
        ["PTTL", params.bucketKey]
      ])
    });
    if (!res.ok) return null;
    const results = await res.json();
    const count = Number(results?.[0]?.result ?? 0);
    const pttlMs = Math.max(0, Number(results?.[1]?.result ?? 0));
    if (!Number.isFinite(count) || count <= 0) {
      return { allowed: true, remaining: params.maxRequests, retryAfterSeconds: 0 };
    }
    return {
      allowed: count < params.maxRequests,
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: Math.max(1, Math.ceil(pttlMs / 1e3))
    };
  } catch {
    return null;
  }
}
async function tryPostgresIncrement(params) {
  if (process.env.VITEST === "true") return null;
  const cfg = getServerSupabaseConfigStatus();
  if (!cfg.urlConfigured || !cfg.serviceRoleConfigured) return null;
  try {
    const adminClient = createServerAdminSupabaseClient();
    const { data, error } = await adminClient.rpc("check_rate_limit_atomic", {
      p_bucket_key: params.bucketKey,
      p_window_ms: params.windowMs,
      p_max_requests: params.maxRequests
    });
    if (error || !data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== "object") return null;
    const typed = row;
    const count = Number(typed.current_count ?? 0);
    return {
      allowed: Boolean(typed.allowed),
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: Math.max(1, Number(typed.retry_after_seconds ?? 1))
    };
  } catch {
    return null;
  }
}
async function tryPostgresStatus(params) {
  if (process.env.VITEST === "true") return null;
  const cfg = getServerSupabaseConfigStatus();
  if (!cfg.urlConfigured || !cfg.serviceRoleConfigured) return null;
  try {
    const adminClient = createServerAdminSupabaseClient();
    const { data, error } = await adminClient.rpc("get_rate_limit_status", {
      p_bucket_key: params.bucketKey
    });
    if (error || !data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== "object") return null;
    const typed = row;
    const count = Number(typed.current_count ?? 0);
    const retry = Number(typed.retry_after_seconds ?? 0);
    return {
      allowed: count < params.maxRequests,
      remaining: Math.max(0, params.maxRequests - count),
      retryAfterSeconds: count >= params.maxRequests ? Math.max(1, retry) : 0
    };
  } catch {
    return null;
  }
}
async function clearDistributedBucket(bucketKey) {
  if (process.env.VITEST === "true") return;
  const upstashUrl = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const upstashToken = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (upstashUrl && upstashToken) {
    try {
      await fetch(`${upstashUrl.replace(/\/+$/, "")}/del/${encodeURIComponent(bucketKey)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${upstashToken}` }
      });
    } catch {
    }
  }
  const cfg = getServerSupabaseConfigStatus();
  if (cfg.urlConfigured && cfg.serviceRoleConfigured) {
    try {
      const adminClient = createServerAdminSupabaseClient();
      await adminClient.rpc("clear_rate_limit_bucket", { p_bucket_key: bucketKey });
    } catch {
    }
  }
}
async function consumeRateLimit(params) {
  const bucketKey = `${params.keyPrefix}:${params.clientKey}`;
  const upstash = await tryUpstashIncrement({
    bucketKey,
    windowMs: params.windowMs,
    maxRequests: params.maxRequests
  });
  if (upstash) return upstash;
  const pg = await tryPostgresIncrement({
    bucketKey,
    windowMs: params.windowMs,
    maxRequests: params.maxRequests
  });
  if (pg) return pg;
  return checkMemoryBucket({
    keyPrefix: params.keyPrefix,
    clientKey: params.clientKey,
    windowMs: params.windowMs,
    maxRequests: params.maxRequests,
    increment: true
  });
}
function usernameBucketDigest(username) {
  return crypto3.createHash("sha256").update(username.trim().toLowerCase()).digest("hex");
}
async function assertUsernameLoginAllowed(username) {
  const digest = usernameBucketDigest(username);
  const bucketKey = `auth:lockout:user:${digest}`;
  const upstash = await tryUpstashReadCount({
    bucketKey,
    windowMs: USERNAME_LOCKOUT_WINDOW_MS,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS
  });
  if (upstash && !upstash.allowed) {
    throw new AppError("RATE_LIMITED", {
      messages: {
        en: `Too many failed login attempts for this username. Please wait ${Math.ceil(upstash.retryAfterSeconds / 60)} minute(s) before trying again.`,
        km: `\u1782\u178E\u1793\u17B8\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1795\u17D2\u17A2\u17B6\u1780\u1794\u178E\u17D2\u178F\u17C4\u17C7\u17A2\u17B6\u179F\u1793\u17D2\u1793\u178A\u17C4\u1799\u179F\u17B6\u179A\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1785\u17BC\u179B\u1781\u17BB\u179F\u1785\u17D2\u179A\u17BE\u1793\u178A\u1784\u17D4 \u179F\u17BC\u1798\u179A\u1784\u17CB\u1785\u17B6\u17C6 ${Math.ceil(upstash.retryAfterSeconds / 60)} \u1793\u17B6\u1791\u17B8\u1798\u17BB\u1793\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4`
      }
    });
  }
  const pg = await tryPostgresStatus({
    bucketKey,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS
  });
  if (pg && !pg.allowed) {
    throw new AppError("RATE_LIMITED", {
      messages: {
        en: `Too many failed login attempts for this username. Please wait ${Math.ceil(pg.retryAfterSeconds / 60)} minute(s) before trying again.`,
        km: `\u1782\u178E\u1793\u17B8\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1795\u17D2\u17A2\u17B6\u1780\u1794\u178E\u17D2\u178F\u17C4\u17C7\u17A2\u17B6\u179F\u1793\u17D2\u1793\u178A\u17C4\u1799\u179F\u17B6\u179A\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1785\u17BC\u179B\u1781\u17BB\u179F\u1785\u17D2\u179A\u17BE\u1793\u178A\u1784\u17D4 \u179F\u17BC\u1798\u179A\u1784\u17CB\u1785\u17B6\u17C6 ${Math.ceil(pg.retryAfterSeconds / 60)} \u1793\u17B6\u1791\u17B8\u1798\u17BB\u1793\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4`
      }
    });
  }
  const mem = checkMemoryBucket({
    keyPrefix: "auth:lockout:user",
    clientKey: digest,
    windowMs: USERNAME_LOCKOUT_WINDOW_MS,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS,
    increment: false
  });
  if (!mem.allowed) {
    throw new AppError("RATE_LIMITED", {
      messages: {
        en: `Too many failed login attempts for this username. Please wait ${Math.ceil(mem.retryAfterSeconds / 60)} minute(s) before trying again.`,
        km: `\u1782\u178E\u1793\u17B8\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1795\u17D2\u17A2\u17B6\u1780\u1794\u178E\u17D2\u178F\u17C4\u17C7\u17A2\u17B6\u179F\u1793\u17D2\u1793\u178A\u17C4\u1799\u179F\u17B6\u179A\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1785\u17BC\u179B\u1781\u17BB\u179F\u1785\u17D2\u179A\u17BE\u1793\u178A\u1784\u17D4 \u179F\u17BC\u1798\u179A\u1784\u17CB\u1785\u17B6\u17C6 ${Math.ceil(mem.retryAfterSeconds / 60)} \u1793\u17B6\u1791\u17B8\u1798\u17BB\u1793\u1796\u17D2\u1799\u17B6\u1799\u17B6\u1798\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4`
      }
    });
  }
}
async function recordUsernameLoginFailure(username) {
  const digest = usernameBucketDigest(username);
  await consumeRateLimit({
    keyPrefix: "auth:lockout:user",
    clientKey: digest,
    windowMs: USERNAME_LOCKOUT_WINDOW_MS,
    maxRequests: USERNAME_LOCKOUT_MAX_ATTEMPTS
  });
}
async function clearUsernameLoginFailures(username) {
  const digest = usernameBucketDigest(username);
  stores.get("auth:lockout:user")?.delete(digest);
  await clearDistributedBucket(`auth:lockout:user:${digest}`);
}
function createRateLimiter(options) {
  getOrCreateMemoryStore(options.keyPrefix);
  return async (req, res, next) => {
    try {
      const clientKey = options.keyGenerator ? options.keyGenerator(req) : extractClientIp(req);
      const result = await consumeRateLimit({
        keyPrefix: options.keyPrefix,
        clientKey,
        windowMs: options.windowMs,
        maxRequests: options.maxRequests
      });
      res.setHeader("X-RateLimit-Limit", String(options.maxRequests));
      res.setHeader("X-RateLimit-Remaining", String(result.remaining));
      if (!result.allowed) {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
        next(new AppError("RATE_LIMITED"));
        return;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

// src/lib/permissions/escalation-guard.ts
function forbiddenEscalation(en, km) {
  return new AppError("AUTH_FORBIDDEN", {
    messages: { en, km }
  });
}
function actorHasAllPermissions(actorEffectivePermissions, requiredPermissions) {
  const actorSet = new Set(actorEffectivePermissions);
  return requiredPermissions.every((perm) => actorSet.has(perm));
}
function assertCanAssignRole(params) {
  if (params.actorRoleKey === "admin") {
    return;
  }
  if (params.targetRoleKey === "admin") {
    throw forbiddenEscalation(
      "Only an Admin can assign the Admin role or create Admin accounts.",
      "\u1798\u17B6\u1793\u178F\u17C2\u1782\u178E\u1793\u17B8 Admin \u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7\u178A\u17C2\u179B\u17A2\u17B6\u1785\u1794\u1784\u17D2\u1780\u17BE\u178F \u17AC\u1795\u17D2\u178F\u179B\u17CB\u178F\u17BD\u1793\u17B6\u1791\u17B8 Admin \u1794\u17B6\u1793\u17D4"
    );
  }
  if (!actorHasAllPermissions(params.actorEffectivePermissions, params.targetRolePermissions)) {
    throw forbiddenEscalation(
      "You cannot assign a role containing permissions you do not hold.",
      "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1795\u17D2\u178F\u179B\u17CB\u178F\u17BD\u1793\u17B6\u1791\u17B8\u178A\u17C2\u179B\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7\u179B\u17BE\u179F\u1796\u17B8\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1795\u17D2\u1791\u17B6\u179B\u17CB\u1781\u17D2\u179B\u17BD\u1793\u179A\u1794\u179F\u17CB\u17A2\u17D2\u1793\u1780\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    );
  }
}
function assertCanModifyTargetUser(params) {
  if (params.actorRoleKey === "admin") {
    return;
  }
  if (params.targetCurrentRoleKey === "admin") {
    throw forbiddenEscalation(
      "Only an Admin can modify an Admin account.",
      "\u1798\u17B6\u1793\u178F\u17C2\u1782\u178E\u1793\u17B8 Admin \u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7\u178A\u17C2\u179B\u17A2\u17B6\u1785\u1780\u17C2\u1794\u17D2\u179A\u17C2\u1782\u178E\u1793\u17B8 Admin \u1794\u17B6\u1793\u17D4"
    );
  }
  if (params.roleChanged) {
    if (params.targetUserId === params.actorUserId) {
      throw forbiddenEscalation(
        "Non-Admin users cannot change their own role.",
        "\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB\u1780\u17D2\u179A\u17C5\u1796\u17B8 Admin \u1798\u17B7\u1793\u17A2\u17B6\u1785\u1780\u17C2\u178F\u17BD\u1793\u17B6\u1791\u17B8\u179A\u1794\u179F\u17CB\u1781\u17D2\u179B\u17BD\u1793\u17AF\u1784\u1794\u17B6\u1793\u1791\u17C1\u17D4"
      );
    }
    assertCanAssignRole({
      actorRoleKey: params.actorRoleKey,
      actorEffectivePermissions: params.actorEffectivePermissions,
      targetRoleKey: params.targetNextRoleKey,
      targetRolePermissions: params.targetNextRolePermissions
    });
  }
}
function assertCanResetTargetPassword(params) {
  if (params.actorRoleKey === "admin") {
    return;
  }
  if (params.targetRoleKey === "admin") {
    throw forbiddenEscalation(
      "Only an Admin can reset an Admin account password.",
      "\u1798\u17B6\u1793\u178F\u17C2\u1782\u178E\u1793\u17B8 Admin \u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7\u178A\u17C2\u179B\u17A2\u17B6\u1785\u1780\u17C6\u178E\u178F\u17CB\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u179A\u1794\u179F\u17CB Admin \u17A1\u17BE\u1784\u179C\u17B7\u1789\u1794\u17B6\u1793\u17D4"
    );
  }
}
function assertCanModifyRolePermissions(params) {
  if (params.actorRoleKey === "admin") {
    return;
  }
  if (params.targetRoleKey === "admin") {
    throw forbiddenEscalation(
      "Only an Admin can modify the Admin role permissions.",
      "\u1798\u17B6\u1793\u178F\u17C2\u1782\u178E\u1793\u17B8 Admin \u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7\u178A\u17C2\u179B\u17A2\u17B6\u1785\u1780\u17C2\u179F\u17B7\u1791\u17D2\u1792\u17B7\u179A\u1794\u179F\u17CB\u178F\u17BD\u1793\u17B6\u1791\u17B8 Admin \u1794\u17B6\u1793\u17D4"
    );
  }
  if (!actorHasAllPermissions(params.actorEffectivePermissions, params.existingRolePermissions)) {
    throw forbiddenEscalation(
      "You cannot modify a role that includes permissions you do not hold.",
      "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1780\u17C2\u1794\u17D2\u179A\u17C2\u178F\u17BD\u1793\u17B6\u1791\u17B8\u178A\u17C2\u179B\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1781\u17D2\u1796\u179F\u17CB\u1787\u17B6\u1784\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1795\u17D2\u1791\u17B6\u179B\u17CB\u1781\u17D2\u179B\u17BD\u1793\u179A\u1794\u179F\u17CB\u17A2\u17D2\u1793\u1780\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    );
  }
  if (!actorHasAllPermissions(params.actorEffectivePermissions, params.requestedRolePermissions)) {
    throw forbiddenEscalation(
      "You cannot grant role permissions that you do not hold.",
      "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1795\u17D2\u178F\u179B\u17CB\u179F\u17B7\u1791\u17D2\u1792\u17B7\u178A\u17C2\u179B\u1781\u17D2\u179B\u17BD\u1793\u17A2\u17D2\u1793\u1780\u1795\u17D2\u1791\u17B6\u179B\u17CB\u1798\u17B7\u1793\u1798\u17B6\u1793\u1791\u17C5\u17B1\u17D2\u1799\u178F\u17BD\u1793\u17B6\u1791\u17B8\u178E\u17B6\u1798\u17BD\u1799\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    );
  }
}
function assertCanUpsertUserOverride(params) {
  if (params.actorRoleKey === "admin") {
    return;
  }
  if (params.targetRoleKey === "admin") {
    throw forbiddenEscalation(
      "Only an Admin can modify permission overrides for an Admin account.",
      "\u1798\u17B6\u1793\u178F\u17C2\u1782\u178E\u1793\u17B8 Admin \u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7\u178A\u17C2\u179B\u17A2\u17B6\u1785\u1780\u17C2\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1796\u17B7\u179F\u17C1\u179F\u179A\u1794\u179F\u17CB\u1782\u178E\u1793\u17B8 Admin \u1794\u17B6\u1793\u17D4"
    );
  }
  if (params.targetUserId === params.actorUserId && params.effect === "ALLOW") {
    throw forbiddenEscalation(
      "Non-Admin users cannot grant permission overrides to themselves.",
      "\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB\u1780\u17D2\u179A\u17C5\u1796\u17B8 Admin \u1798\u17B7\u1793\u17A2\u17B6\u1785\u1795\u17D2\u178F\u179B\u17CB\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1794\u1793\u17D2\u1790\u17C2\u1798\u17B1\u17D2\u1799\u1781\u17D2\u179B\u17BD\u1793\u17AF\u1784\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    );
  }
  if (params.effect === "ALLOW" && !actorHasAllPermissions(params.actorEffectivePermissions, [params.permissionKey])) {
    throw forbiddenEscalation(
      "You cannot grant a permission override that you do not hold.",
      "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1795\u17D2\u178F\u179B\u17CB\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1796\u17B7\u179F\u17C1\u179F\u178A\u17C2\u179B\u1781\u17D2\u179B\u17BD\u1793\u17A2\u17D2\u1793\u1780\u1795\u17D2\u1791\u17B6\u179B\u17CB\u1798\u17B7\u1793\u1798\u17B6\u1793\u1794\u17B6\u1793\u1791\u17C1\u17D4"
    );
  }
}
function planRolePermissionDiff(existingPermissionIds, desiredPermissionIds) {
  const existingSet = new Set(existingPermissionIds);
  const desiredSet = new Set(desiredPermissionIds);
  const toAdd = Array.from(desiredSet).filter((id) => !existingSet.has(id));
  const toRemove = Array.from(existingSet).filter((id) => !desiredSet.has(id));
  return { toAdd, toRemove };
}

// src/modules/auth/recovery-url.ts
function resolveSafeRedirectUrl(headers, requestedRedirectTo, fallbackProtocol) {
  const rawForwardedHost = headers["x-forwarded-host"];
  const rawHost = headers.host;
  const hostCandidate = (Array.isArray(rawForwardedHost) ? rawForwardedHost[0] : rawForwardedHost) || (Array.isArray(rawHost) ? rawHost[0] : rawHost) || "";
  const normalizedHost = hostCandidate.split(",")[0]?.trim().toLowerCase() ?? "";
  if (requestedRedirectTo && requestedRedirectTo.trim().length > 0) {
    try {
      const parsed = new URL(requestedRedirectTo.trim());
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return void 0;
      }
      if (normalizedHost && parsed.host.toLowerCase() !== normalizedHost) {
        return void 0;
      }
      return parsed.origin;
    } catch {
      return void 0;
    }
  }
  if (!normalizedHost) {
    return void 0;
  }
  const rawForwardedProto = headers["x-forwarded-proto"];
  const protoCandidate = (Array.isArray(rawForwardedProto) ? rawForwardedProto[0] : rawForwardedProto) || fallbackProtocol || (normalizedHost.startsWith("localhost") || normalizedHost.startsWith("127.0.0.1") ? "http" : "https");
  const normalizedProto = protoCandidate.split(",")[0]?.trim().toLowerCase();
  const safeProto = normalizedProto === "http" || normalizedProto === "https" ? normalizedProto : "https";
  return `${safeProto}://${normalizedHost}`;
}
function formatSupabaseAuthError(rawMessage, locale, errorCode) {
  const lower = `${errorCode ?? ""} ${rawMessage}`.toLowerCase();
  if (lower.includes("otp_expired") || lower.includes("expired") || lower.includes("invalid") && lower.includes("link") || lower.includes("access_denied")) {
    return locale === "km" ? "\u178F\u17C6\u178E\u1797\u17D2\u1787\u17B6\u1794\u17CB\u1780\u17C6\u178E\u178F\u17CB\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u17A1\u17BE\u1784\u179C\u17B7\u1789\u1794\u17B6\u1793\u1795\u17BB\u178F\u1780\u17C6\u178E\u178F\u17CB \u17AC\u1798\u17B7\u1793\u178F\u17D2\u179A\u17B9\u1798\u178F\u17D2\u179A\u17BC\u179C\u17D4 \u179F\u17BC\u1798\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u178F\u17C6\u178E\u1797\u17D2\u1787\u17B6\u1794\u17CB\u1790\u17D2\u1798\u17B8\u1798\u17D2\u178F\u1784\u1791\u17C0\u178F\u17D4" : "This password reset link is invalid or has expired. Please request a new reset link.";
  }
  if (lower.includes("rate limit") || lower.includes("over_email_send_rate_limit") || lower.includes("security purposes, you can only request this after")) {
    return locale === "km" ? "\u17A2\u17D2\u1793\u1780\u1794\u17B6\u1793\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u1795\u17D2\u1789\u17BE\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u1785\u17D2\u179A\u17BE\u1793\u178A\u1784\u1796\u17C1\u1780\u1780\u17D2\u1793\u17BB\u1784\u179A\u1799\u17C8\u1796\u17C1\u179B\u1781\u17D2\u179B\u17B8 (Supabase Free SMTP \u1798\u17B6\u1793\u1780\u1798\u17D2\u179A\u17B7\u178F\u1794\u17D2\u179A\u17A0\u17C2\u179B 2\u20134 \u17A2\u17CA\u17B8\u1798\u17C2\u179B/\u1798\u17C9\u17C4\u1784)\u17D4 \u179F\u17BC\u1798\u179A\u1784\u17CB\u1785\u17B6\u17C6\u1794\u1793\u17D2\u178F\u17B7\u1785 \u17AC\u1791\u17B6\u1780\u17CB\u1791\u1784 Admin \u178A\u17BE\u1798\u17D2\u1794\u17B8\u1780\u17C6\u178E\u178F\u17CB\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u1787\u17C6\u1793\u17BD\u179F\u17D4" : "Email rate limit reached (Supabase built-in SMTP allows only a few emails per hour). Please wait or ask an Admin to reset your password.";
  }
  if (lower.includes("redirect") && (lower.includes("not allowed") || lower.includes("invalid") || lower.includes("url"))) {
    return locale === "km" ? "\u178F\u17C6\u178E\u1797\u17D2\u1787\u17B6\u1794\u17CB Redirect URL \u1798\u17B7\u1793\u1791\u17B6\u1793\u17CB\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u17A2\u1793\u17BB\u1789\u17D2\u1789\u17B6\u178F\u1780\u17D2\u1793\u17BB\u1784 Supabase \u1791\u17C1\u17D4 \u179F\u17BC\u1798\u1794\u1793\u17D2\u1790\u17C2\u1798 Domain \u179A\u1794\u179F\u17CB\u17A2\u17D2\u1793\u1780\u1791\u17C5\u1780\u17D2\u1793\u17BB\u1784 Supabase Authentication \u2192 URL Configuration \u2192 Redirect URLs\u17D4" : "Redirect URL is not allowed in Supabase. Add your deployment URL to Supabase Authentication \u2192 URL Configuration \u2192 Redirect URLs.";
  }
  if (lower.includes("error sending recovery email") || lower.includes("smtp") || lower.includes("email_address_not_authorized")) {
    return locale === "km" ? "\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1795\u17D2\u1789\u17BE\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u179F\u17D2\u178F\u17B6\u179A\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u178F\u17B6\u1798 Supabase SMTP \u1794\u17B6\u1793\u1791\u17C1\u17D4 \u179F\u17BC\u1798\u1796\u17B7\u1793\u17B7\u178F\u17D2\u1799\u1780\u17B6\u179A\u1780\u17C6\u178E\u178F\u17CB SMTP/Redirect URLs \u1780\u17D2\u1793\u17BB\u1784 Supabase \u17AC\u179F\u17D2\u1793\u17BE Admin \u1780\u17C6\u178E\u178F\u17CB\u1787\u17C6\u1793\u17BD\u179F\u17D4" : "Unable to send recovery email via Supabase SMTP. Please verify Supabase SMTP/Redirect URLs or ask an Admin to reset the password.";
  }
  if (lower.includes("same_password") || lower.includes("different from the old password")) {
    return locale === "km" ? "\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u1790\u17D2\u1798\u17B8\u178F\u17D2\u179A\u17BC\u179C\u178F\u17C2\u1781\u17BB\u179F\u1796\u17B8\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u1785\u17B6\u179F\u17CB\u179A\u1794\u179F\u17CB\u17A2\u17D2\u1793\u1780\u17D4" : "Your new password must be different from your previous password.";
  }
  if (lower.includes("weak_password") || lower.includes("password should be at least")) {
    return locale === "km" ? "\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u1790\u17D2\u1798\u17B8\u1798\u17B7\u1793\u1791\u17B6\u1793\u17CB\u179A\u17B9\u1784\u1798\u17B6\u17C6\u1782\u17D2\u179A\u1794\u17CB\u1782\u17D2\u179A\u17B6\u1793\u17CB\u178F\u17B6\u1798\u1782\u17C4\u179B\u1780\u17B6\u179A\u178E\u17CD Supabase \u1791\u17C1 (\u179F\u17BC\u1798\u1794\u17D2\u179A\u17BE\u17A2\u1780\u17D2\u179F\u179A\u1792\u17C6 \u17A2\u1780\u17D2\u179F\u179A\u178F\u17BC\u1785 \u1793\u17B7\u1784\u179B\u17C1\u1781\u1799\u17C9\u17B6\u1784\u178F\u17B7\u1785 \u17E8 \u178F\u17BD)\u17D4" : "New password does not meet Supabase password strength requirements.";
  }
  if (lower.includes("auth session missing") || lower.includes("session_not_found")) {
    return locale === "km" ? "\u179C\u1782\u17D2\u1782\u1780\u17C6\u178E\u178F\u17CB\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u17A1\u17BE\u1784\u179C\u17B7\u1789\u1798\u17B7\u1793\u1798\u17B6\u1793 \u17AC\u1794\u17B6\u1793\u1795\u17BB\u178F\u1780\u17C6\u178E\u178F\u17CB\u17D4 \u179F\u17BC\u1798\u1785\u17BB\u1785 \xAB\u1797\u17D2\u179B\u17C1\u1785\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB?\xBB \u178A\u17BE\u1798\u17D2\u1794\u17B8\u179F\u17D2\u1793\u17BE\u179F\u17BB\u17C6\u178F\u17C6\u178E\u1797\u17D2\u1787\u17B6\u1794\u17CB\u1790\u17D2\u1798\u17B8\u17D4" : "Your password recovery session is missing or expired. Please request a new reset link.";
  }
  return rawMessage;
}

// src/modules/auth/routes.ts
var uuidParamSchema2 = z3.string().uuid();
function requireUuidParam(value) {
  return parseWithAppError(uuidParamSchema2, value);
}
async function countActiveAdmins() {
  const adminClient = createServerAdminSupabaseClient();
  const { data: adminRole } = await adminClient.from("roles").select("id").eq("role_key", "admin").single();
  if (!adminRole) {
    return 0;
  }
  const { count, error } = await adminClient.from("user_profiles").select("id", { count: "exact", head: true }).eq("role_id", adminRole.id).eq("is_active", true).is("deleted_at", null);
  if (error) {
    throw new AppError("INTERNAL_ERROR", { cause: error });
  }
  return count ?? 0;
}
async function writeAuditLog(params) {
  const adminClient = createServerAdminSupabaseClient();
  const record = buildImmutableAuditRecord(params);
  const { error } = await adminClient.from("audit_logs").insert(record);
  if (error) {
    logger.error("audit", "insert_failed", { module: params.module, action: params.action });
  }
}
function maskEmailForAudit(email) {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}
function maskUsernameForAudit(username) {
  const normalized = username.trim().toLowerCase();
  const prefix = normalized.slice(0, Math.min(2, normalized.length));
  return `${prefix}***`;
}
function buildInternalAuthEmail() {
  return `noemail_${crypto4.randomUUID()}@internal.retailpro.local`;
}
function normalizeOptionalEmail(email) {
  const trimmed = email?.trim().toLowerCase() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}
function isMissingUsernameColumnError(err) {
  if (!err) return false;
  return err.code === "42703" || Boolean(err.message?.toLowerCase().includes("username") && err.message?.toLowerCase().includes("column"));
}
function isInternalPlaceholderEmail(email) {
  return Boolean(email && email.trim().toLowerCase().endsWith("@internal.retailpro.local"));
}
function mapSupabasePasswordResetError(err) {
  const rawMessage = err.message ?? "";
  const code = err.code ?? "";
  const lower = `${code} ${rawMessage}`.toLowerCase();
  if (err.status === 429 || lower.includes("rate limit") || lower.includes("over_email_send_rate_limit") || lower.includes("security purposes, you can only request this after") || lower.includes("too many requests")) {
    return new AppError("RATE_LIMITED", {
      messages: {
        en: formatSupabaseAuthError(rawMessage, "en", code),
        km: formatSupabaseAuthError(rawMessage, "km", code)
      },
      cause: err
    });
  }
  if (lower.includes("redirect") && (lower.includes("not allowed") || lower.includes("invalid") || lower.includes("url"))) {
    return new AppError("VALIDATION_FAILED", {
      messages: {
        en: formatSupabaseAuthError(rawMessage, "en", code),
        km: formatSupabaseAuthError(rawMessage, "km", code)
      },
      cause: err
    });
  }
  return new AppError("CONFIG_MISSING", {
    messages: {
      en: "Unable to send password reset email via Supabase. Please verify Supabase Redirect URLs / SMTP settings or ask an Admin to reset your password.",
      km: "\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1795\u17D2\u1789\u17BE\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u1780\u17C6\u178E\u178F\u17CB\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u178F\u17B6\u1798 Supabase \u1794\u17B6\u1793\u1791\u17C1\u17D4 \u179F\u17BC\u1798\u1796\u17B7\u1793\u17B7\u178F\u17D2\u1799 Redirect URLs / SMTP \u1780\u17D2\u1793\u17BB\u1784 Supabase \u17AC\u1791\u17B6\u1780\u17CB\u1791\u1784 Admin \u178A\u17BE\u1798\u17D2\u1794\u17B8\u1780\u17C6\u178E\u178F\u17CB\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u1790\u17D2\u1798\u17B8\u17D4"
    },
    cause: err
  });
}
var passwordChangedSchema = z3.object({
  source: z3.enum(["profile", "recovery"]).default("profile")
});
function timingSafeTokenMatch(provided, expected) {
  const providedDigest = crypto4.createHash("sha256").update(provided).digest();
  const expectedDigest = crypto4.createHash("sha256").update(expected).digest();
  return crypto4.timingSafeEqual(providedDigest, expectedDigest);
}
var bootstrapAdminQueue = Promise.resolve();
async function withBootstrapMutex(fn) {
  const prev = bootstrapAdminQueue;
  let release;
  bootstrapAdminQueue = new Promise((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}
function createPhase2AuthRouter() {
  const router = Router2();
  const publicConfigLimiter = createRateLimiter({
    keyPrefix: "auth:public-config",
    windowMs: 6e4,
    maxRequests: 60
  });
  const bootstrapAdminLimiter = createRateLimiter({
    keyPrefix: "auth:bootstrap-admin",
    windowMs: 15 * 6e4,
    maxRequests: 10
  });
  const loginFailedLimiter = createRateLimiter({
    keyPrefix: "auth:login-failed",
    windowMs: 15 * 6e4,
    maxRequests: 15
  });
  const usernameLoginLimiter = createRateLimiter({
    keyPrefix: "auth:login-username",
    windowMs: 15 * 6e4,
    maxRequests: 30
  });
  const passwordResetLimiter = createRateLimiter({
    keyPrefix: "auth:request-reset",
    windowMs: 15 * 6e4,
    maxRequests: 10
  });
  router.get("/auth/public-config", publicConfigLimiter, (_req, res) => {
    const resolved = resolvePublicSupabaseFromRecord(process.env);
    const configured = Boolean(resolved.supabaseUrl && resolved.supabaseAnonKey);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      ok: true,
      configured,
      reason: configured ? null : resolved.hasMisconfiguredSecretKey ? "SECRET_KEY_IN_PUBLIC_ENV" : resolved.hasMaskedKeyPlaceholder ? "MASKED_KEY_PLACEHOLDER" : "MISSING_PUBLIC_CONFIG",
      missingKeys: resolved.missingKeys,
      vercelEnv: configured ? null : process.env.VERCEL_ENV?.trim() || null,
      detectedEnvKeys: configured ? [] : getSafeSupabaseEnvKeyNames(process.env),
      supabaseUrl: configured ? resolved.supabaseUrl : null,
      supabaseAnonKey: configured ? resolved.supabaseAnonKey : null
    });
  });
  router.get("/auth/bootstrap-status", async (_req, res, next) => {
    try {
      const activeAdmins = await countActiveAdmins();
      res.json({ ok: true, needsAdminSetup: activeAdmins === 0 });
    } catch (error) {
      next(error);
    }
  });
  router.post(
    "/auth/bootstrap-admin",
    bootstrapAdminLimiter,
    async (req, res, next) => {
      try {
        const configuredToken = process.env.BOOTSTRAP_TOKEN?.trim() || process.env.ADMIN_BOOTSTRAP_TOKEN?.trim() || "";
        const providedHeader = typeof req.headers["x-bootstrap-token"] === "string" ? req.headers["x-bootstrap-token"].trim() : "";
        const providedBodyToken = typeof req.body?.bootstrapToken === "string" ? (req.body.bootstrapToken ?? "").trim() : "";
        const providedToken = providedHeader || providedBodyToken;
        if (process.env.NODE_ENV === "production" && !configuredToken) {
          throw new AppError("AUTH_FORBIDDEN", {
            messages: {
              en: "Public admin bootstrap is disabled in production. Set BOOTSTRAP_TOKEN or seed the initial admin via SQL.",
              km: "\u1780\u17B6\u179A\u1794\u1784\u17D2\u1780\u17BE\u178F\u1782\u178E\u1793\u17B8 Admin \u1787\u17B6\u179F\u17B6\u1792\u17B6\u179A\u178E\u17C8\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u17B7\u1791\u1780\u17D2\u1793\u17BB\u1784 production\u17D4 \u179F\u17BC\u1798\u1780\u17C6\u178E\u178F\u17CB BOOTSTRAP_TOKEN \u17AC\u1794\u1784\u17D2\u1780\u17BE\u178F\u178F\u17B6\u1798 SQL\u17D4"
            }
          });
        }
        if (configuredToken && (!providedToken || !timingSafeTokenMatch(providedToken, configuredToken))) {
          throw new AppError("AUTH_FORBIDDEN", {
            messages: {
              en: "Invalid or missing bootstrap authorization token.",
              km: "Bootstrap token \u1798\u17B7\u1793\u178F\u17D2\u179A\u17B9\u1798\u178F\u17D2\u179A\u17BC\u179C \u17AC\u1798\u17B7\u1793\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1795\u17D2\u178F\u179B\u17CB\u17D4"
            }
          });
        }
        const result = await withBootstrapMutex(async () => {
          const activeAdmins = await countActiveAdmins();
          if (activeAdmins > 0) {
            throw new AppError("AUTH_FORBIDDEN", {
              messages: {
                en: "Initial Admin account has already been claimed.",
                km: "\u1782\u178E\u1793\u17B8 Admin \u178A\u17C6\u1794\u17BC\u1784\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u1784\u17D2\u1780\u17BE\u178F\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
              }
            });
          }
          const body = parseWithAppError(bootstrapAdminSchema, req.body);
          const adminClient = createServerAdminSupabaseClient();
          const { data: existingUsername, error: usernameLookupErr } = await adminClient.from("user_profiles").select("id").eq("username", body.username).is("deleted_at", null).maybeSingle();
          if (isMissingUsernameColumnError(usernameLookupErr)) {
            throw new AppError("CONFIG_MISSING", {
              messages: {
                en: "Database migration 0008_username_login.sql must be applied before creating username accounts.",
                km: "\u179F\u17BC\u1798\u178A\u17C6\u178E\u17BE\u179A\u1780\u17B6\u179A SQL Migration 0008_username_login.sql \u179B\u17BE Supabase \u1787\u17B6\u1798\u17BB\u1793\u179F\u17B7\u1793\u17D4"
              }
            });
          }
          if (existingUsername) {
            throw new AppError("CONFLICT_DUPLICATE", {
              messages: {
                en: "Username already exists.",
                km: "\u1788\u17D2\u1798\u17C4\u17C7\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB (Username) \u1793\u17C1\u17C7\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
              }
            });
          }
          const { data: adminRole, error: roleError } = await adminClient.from("roles").select("id").eq("role_key", "admin").single();
          if (roleError || !adminRole) {
            throw new AppError("CONFIG_MISSING", {
              message: "Admin role not seeded. Run supabase/seed.sql first."
            });
          }
          const realEmail = normalizeOptionalEmail(body.email);
          const authEmail = realEmail ?? buildInternalAuthEmail();
          const { data: createdAuth, error: createAuthError } = await adminClient.auth.admin.createUser({
            email: authEmail,
            password: body.password,
            email_confirm: true,
            user_metadata: {
              username: body.username,
              full_name_en: body.fullNameEn,
              full_name_km: body.fullNameKm || null
            }
          });
          if (createAuthError || !createdAuth.user) {
            throw new AppError("CONFLICT_DUPLICATE", {
              messages: {
                en: createAuthError?.message ?? "Unable to create Admin user.",
                km: "\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1794\u1784\u17D2\u1780\u17BE\u178F\u1782\u178E\u1793\u17B8 Admin \u1794\u17B6\u1793\u1791\u17C1\u17D4 Username \u17AC\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u17A2\u17B6\u1785\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
              }
            });
          }
          const { error: profileError } = await adminClient.from("user_profiles").insert({
            id: createdAuth.user.id,
            username: body.username,
            email: realEmail,
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null,
            role_id: adminRole.id,
            is_active: true
          });
          if (profileError) {
            await adminClient.auth.admin.deleteUser(createdAuth.user.id);
            throw new AppError("INTERNAL_ERROR", { cause: profileError });
          }
          const { data: activeAdminRows } = await adminClient.from("user_profiles").select("id").eq("role_id", adminRole.id).eq("is_active", true).is("deleted_at", null).order("created_at", { ascending: true }).order("id", { ascending: true });
          if (activeAdminRows && activeAdminRows.length > 1 && activeAdminRows[0]?.id !== createdAuth.user.id) {
            await adminClient.from("user_profiles").delete().eq("id", createdAuth.user.id);
            await adminClient.auth.admin.deleteUser(createdAuth.user.id);
            throw new AppError("AUTH_FORBIDDEN", {
              messages: {
                en: "Initial Admin account has already been claimed.",
                km: "\u1782\u178E\u1793\u17B8 Admin \u178A\u17C6\u1794\u17BC\u1784\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u1784\u17D2\u1780\u17BE\u178F\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
              }
            });
          }
          await writeAuditLog({
            actorUserId: createdAuth.user.id,
            action: "CREATE",
            module: "auth",
            recordId: createdAuth.user.id,
            afterValue: {
              username: body.username,
              email: realEmail,
              roleKey: "admin",
              bootstrap: true
            }
          });
          return { userId: createdAuth.user.id };
        });
        res.status(201).json({ ok: true, userId: result.userId });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/auth/login-with-username",
    usernameLoginLimiter,
    async (req, res, next) => {
      try {
        const body = parseWithAppError(signInSchema, req.body);
        await assertUsernameLoginAllowed(body.username);
        const adminClient = createServerAdminSupabaseClient();
        let profileRow = null;
        let profileLookupErr = null;
        const primaryLookup = await adminClient.from("user_profiles").select("id, username, email, is_active").eq("username", body.username).is("deleted_at", null).maybeSingle();
        if (isMissingUsernameColumnError(primaryLookup.error)) {
          const legacyUsers = await adminClient.from("user_profiles").select("id, email, is_active, created_at").is("deleted_at", null).order("created_at", { ascending: true });
          if (legacyUsers.error) {
            profileLookupErr = legacyUsers.error;
          } else {
            const legacyMap = resolveLegacyUsernameMap(legacyUsers.data ?? []);
            const matched = (legacyUsers.data ?? []).find(
              (row) => legacyMap.get(row.id) === body.username
            );
            if (matched) {
              profileRow = {
                id: matched.id,
                username: legacyMap.get(matched.id) ?? deriveBaseUsernameFromEmail(matched.email, matched.id),
                email: matched.email ?? null,
                is_active: matched.is_active
              };
            }
          }
        } else {
          profileRow = primaryLookup.data;
          profileLookupErr = primaryLookup.error;
        }
        const invalidCredsError = () => new AppError("AUTH_UNAUTHORIZED", {
          messages: {
            en: "Invalid username or password.",
            km: "\u1788\u17D2\u1798\u17C4\u17C7\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB \u17AC\u1796\u17B6\u1780\u17D2\u1799\u179F\u1798\u17D2\u1784\u17B6\u178F\u17CB\u1798\u17B7\u1793\u178F\u17D2\u179A\u17B9\u1798\u178F\u17D2\u179A\u17BC\u179C\u17D4"
          }
        });
        if (profileLookupErr || !profileRow || !profileRow.is_active) {
          const maskedUsername = maskUsernameForAudit(body.username);
          await Promise.all([
            recordUsernameLoginFailure(body.username),
            writeAuditLog({
              actorUserId: null,
              action: "LOGIN_FAILED",
              module: "auth",
              recordId: maskedUsername,
              afterValue: { maskedUsername }
            })
          ]);
          throw invalidCredsError();
        }
        const { data: authUserData, error: authUserErr } = await adminClient.auth.admin.getUserById(
          profileRow.id
        );
        const authEmail = authUserData?.user?.email ?? profileRow.email ?? null;
        if (authUserErr || !authEmail) {
          const maskedUsername = maskUsernameForAudit(body.username);
          await Promise.all([
            recordUsernameLoginFailure(body.username),
            writeAuditLog({
              actorUserId: profileRow.id,
              action: "LOGIN_FAILED",
              module: "auth",
              recordId: maskedUsername,
              afterValue: { maskedUsername }
            })
          ]);
          throw invalidCredsError();
        }
        const anonClient = createServerAnonSupabaseClient();
        const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
          email: authEmail,
          password: body.password
        });
        if (signInErr || !signInData.session?.access_token || !signInData.session?.refresh_token) {
          if (signInErr) {
            const lowerMsg = (signInErr.message ?? "").toLowerCase();
            const errCode = signInErr.code ?? null;
            if (errCode !== "invalid_credentials" && !lowerMsg.includes("invalid login credentials")) {
              logger.warn("auth", "sign_in_supabase_error", {
                status: signInErr.status ?? null,
                code: errCode,
                message: signInErr.message
              });
            }
            if (lowerMsg.includes("invalid api key")) {
              throw new AppError("CONFIG_MISSING", {
                messages: {
                  en: "Server Supabase SUPABASE_ANON_KEY is invalid or does not match SUPABASE_URL.",
                  km: "SUPABASE_ANON_KEY \u1793\u17C5\u179B\u17BE Server \u1798\u17B7\u1793\u178F\u17D2\u179A\u17B9\u1798\u178F\u17D2\u179A\u17BC\u179C \u17AC\u1798\u17B7\u1793\u178F\u17D2\u179A\u17BC\u179C\u1782\u17D2\u1793\u17B6\u1787\u17B6\u1798\u17BD\u1799 SUPABASE_URL \u1791\u17C1\u17D4"
                },
                cause: signInErr
              });
            }
          }
          const maskedUsername = maskUsernameForAudit(body.username);
          await Promise.all([
            recordUsernameLoginFailure(body.username),
            writeAuditLog({
              actorUserId: profileRow.id,
              action: "LOGIN_FAILED",
              module: "auth",
              recordId: maskedUsername,
              afterValue: { maskedUsername }
            })
          ]);
          throw invalidCredsError();
        }
        await clearUsernameLoginFailures(body.username);
        res.setHeader("Cache-Control", "no-store");
        res.json({
          ok: true,
          session: {
            access_token: signInData.session.access_token,
            refresh_token: signInData.session.refresh_token
          }
        });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/auth/request-password-reset",
    passwordResetLimiter,
    async (req, res, next) => {
      try {
        const body = parseWithAppError(forgotPasswordRequestSchema, req.body);
        const identifier = body.identifier.trim().toLowerCase();
        const adminClient = createServerAdminSupabaseClient();
        let profileRow = null;
        if (identifier.includes("@")) {
          const { data } = await adminClient.from("user_profiles").select("id, email, is_active").is("deleted_at", null).eq("email", identifier).maybeSingle();
          profileRow = data;
        } else {
          const byUsername = await adminClient.from("user_profiles").select("id, email, is_active").is("deleted_at", null).eq("username", identifier).maybeSingle();
          if (isMissingUsernameColumnError(byUsername.error)) {
            const legacyUsers = await adminClient.from("user_profiles").select("id, email, is_active, created_at").is("deleted_at", null).order("created_at", { ascending: true });
            const legacyMap = resolveLegacyUsernameMap(legacyUsers.data ?? []);
            const matched = (legacyUsers.data ?? []).find(
              (row) => legacyMap.get(row.id) === identifier
            );
            profileRow = matched ? { id: matched.id, email: matched.email ?? null, is_active: matched.is_active } : null;
          } else {
            profileRow = byUsername.data;
          }
        }
        if (profileRow && profileRow.is_active) {
          let recoveryEmail = normalizeOptionalEmail(profileRow.email);
          if (!recoveryEmail) {
            const { data: authUserData, error: authUserErr } = await adminClient.auth.admin.getUserById(profileRow.id);
            const authCandidate = !authUserErr ? normalizeOptionalEmail(authUserData?.user?.email) : null;
            if (authCandidate && !isInternalPlaceholderEmail(authCandidate)) {
              recoveryEmail = authCandidate;
            }
          }
          if (recoveryEmail && !isInternalPlaceholderEmail(recoveryEmail)) {
            const safeRedirectTo = resolveSafeRedirectUrl(
              req.headers,
              body.redirectTo,
              req.protocol
            );
            const anonClient = createServerAnonSupabaseClient();
            const { error: resetErr } = await anonClient.auth.resetPasswordForEmail(
              recoveryEmail,
              safeRedirectTo ? { redirectTo: safeRedirectTo } : void 0
            );
            if (resetErr) {
              logger.warn("auth", "password_reset_email_failed", {
                userId: profileRow.id,
                status: resetErr.status ?? null,
                code: resetErr.code ?? null,
                message: resetErr.message
              });
              throw mapSupabasePasswordResetError(
                resetErr
              );
            }
          }
        }
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/auth/sessions/register",
    requireAuthAndPermission(void 0, { allowUnregisteredSession: true }),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(registerSessionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const rawIp = extractClientIp(req);
        const safeIp = rawIp && /^[0-9a-fA-F:.]+$/.test(rawIp) ? rawIp : null;
        const { data: existing } = await adminClient.from("user_sessions").select("id, revoked_at").eq("user_id", auth.userId).eq("auth_session_id", auth.authSessionId).maybeSingle();
        if (existing?.revoked_at) {
          throw new AppError("AUTH_SESSION_REVOKED");
        }
        let sessionId = existing?.id;
        if (!existing) {
          const { data: inserted, error: insertError } = await adminClient.from("user_sessions").insert({
            user_id: auth.userId,
            auth_session_id: auth.authSessionId,
            device_label: body.deviceLabel,
            browser_label: body.browserLabel,
            ip_address: safeIp
          }).select("id").single();
          if (insertError) {
            throw new AppError("INTERNAL_ERROR", { cause: insertError });
          }
          sessionId = inserted.id;
          await writeAuditLog({
            actorUserId: auth.userId,
            action: "LOGIN",
            module: "auth",
            recordId: inserted.id,
            afterValue: {
              deviceLabel: body.deviceLabel,
              browserLabel: body.browserLabel,
              ipAddress: safeIp
            }
          });
        } else {
          await adminClient.from("user_sessions").update({
            device_label: body.deviceLabel,
            browser_label: body.browserLabel,
            last_active_at: (/* @__PURE__ */ new Date()).toISOString()
          }).eq("id", existing.id);
        }
        res.json({
          ok: true,
          sessionId,
          profile: auth.profile,
          effectivePermissions: auth.effectivePermissions
        });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/auth/sessions/revoke-current",
    requireAuthAndPermission(void 0, { allowUnregisteredSession: true }),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adminClient = createServerAdminSupabaseClient();
        const { data: revokedRows } = await adminClient.from("user_sessions").update({
          revoked_at: (/* @__PURE__ */ new Date()).toISOString(),
          revoked_by: auth.userId
        }).eq("user_id", auth.userId).eq("auth_session_id", auth.authSessionId).is("revoked_at", null).select("id");
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "LOGOUT",
          module: "auth",
          recordId: revokedRows?.[0]?.id ?? auth.userId,
          afterValue: {
            authSessionId: auth.authSessionId
          }
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/auth/login-failed",
    loginFailedLimiter,
    async (req, res, next) => {
      try {
        const body = parseWithAppError(loginFailedAuditSchema, req.body);
        const maskedIdentifier = body.username ? maskUsernameForAudit(body.username) : maskEmailForAudit(body.email ?? "");
        await writeAuditLog({
          actorUserId: null,
          action: "LOGIN_FAILED",
          module: "auth",
          recordId: maskedIdentifier,
          afterValue: {
            maskedIdentifier
          }
        });
        res.status(202).json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/auth/password-changed",
    requireAuthAndPermission(void 0, { allowUnregisteredSession: true }),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(passwordChangedSchema, req.body ?? {});
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "PASSWORD_CHANGE",
          module: "auth",
          recordId: auth.userId,
          afterValue: {
            source: body.source
          }
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/auth/me",
    requireAuthAndPermission(),
    async (req, res) => {
      const auth = req.auth;
      res.json({
        ok: true,
        profile: auth.profile,
        effectivePermissions: auth.effectivePermissions,
        authSessionId: auth.authSessionId
      });
    }
  );
  router.patch(
    "/auth/me/preferences",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(userPreferencesSchema, req.body);
        const patch = {};
        if (body.preferredLocale !== void 0) patch.preferred_locale = body.preferredLocale;
        if (body.preferredTheme !== void 0) patch.preferred_theme = body.preferredTheme;
        if (Object.keys(patch).length > 0) {
          const adminClient = createServerAdminSupabaseClient();
          const { error } = await adminClient.from("user_profiles").update(patch).eq("id", auth.userId);
          if (error) {
            throw new AppError("INTERNAL_ERROR", { cause: error });
          }
          invalidateAuthCache(auth.userId);
        }
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/sessions",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const requestedUserId = typeof req.query.userId === "string" && req.query.userId.length > 0 ? req.query.userId : auth.userId;
        if (requestedUserId !== auth.userId && !auth.effectivePermissions.includes("users.manage")) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const adminClient = createServerAdminSupabaseClient();
        const query = adminClient.from("user_sessions").select(
          "id, user_id, auth_session_id, device_label, browser_label, ip_address, login_at, last_active_at, revoked_at"
        ).order("last_active_at", { ascending: false }).limit(50);
        const { data, error } = req.query.all === "true" && auth.effectivePermissions.includes("users.manage") ? await query : await query.eq("user_id", requestedUserId);
        if (error) {
          throw new AppError("INTERNAL_ERROR", { cause: error });
        }
        const sessions = (data ?? []).map((row) => ({
          id: row.id,
          userId: row.user_id,
          authSessionId: row.auth_session_id,
          deviceLabel: row.device_label,
          browserLabel: row.browser_label,
          ipAddress: row.ip_address ? String(row.ip_address) : null,
          loginAt: row.login_at,
          lastActiveAt: row.last_active_at,
          revokedAt: row.revoked_at,
          isCurrent: row.user_id === auth.userId && row.auth_session_id === auth.authSessionId
        }));
        res.json({ ok: true, sessions });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/sessions/:id/revoke",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const sessionId = req.params.id;
        const adminClient = createServerAdminSupabaseClient();
        const { data: target, error: findError } = await adminClient.from("user_sessions").select("id, user_id, auth_session_id, revoked_at").eq("id", sessionId).single();
        if (findError || !target) {
          throw new AppError("NOT_FOUND");
        }
        const isSelf = target.user_id === auth.userId;
        if (!isSelf && !auth.effectivePermissions.includes("users.manage")) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        if (!target.revoked_at) {
          const { error: updateError } = await adminClient.from("user_sessions").update({
            revoked_at: (/* @__PURE__ */ new Date()).toISOString(),
            revoked_by: auth.userId
          }).eq("id", target.id);
          if (updateError) {
            throw new AppError("INTERNAL_ERROR", { cause: updateError });
          }
          await writeAuditLog({
            actorUserId: auth.userId,
            action: "SESSION_REVOKE",
            module: "sessions",
            recordId: target.id,
            afterValue: {
              targetUserId: target.user_id,
              revokedBySelf: isSelf
            }
          });
        }
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/users",
    requireAuthAndPermission("users.manage"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        let usersQuery = await adminClient.from("user_profiles").select(
          "id, username, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)"
        ).is("deleted_at", null).order("created_at", { ascending: true });
        if (isMissingUsernameColumnError(usersQuery.error)) {
          const legacyQuery = await adminClient.from("user_profiles").select(
            "id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)"
          ).is("deleted_at", null).order("created_at", { ascending: true });
          const legacyMap = resolveLegacyUsernameMap(legacyQuery.data ?? []);
          usersQuery = {
            ...legacyQuery,
            data: (legacyQuery.data ?? []).map((row) => ({
              ...row,
              username: legacyMap.get(row.id) ?? deriveBaseUsernameFromEmail(row.email, row.id)
            }))
          };
        }
        if (usersQuery.error) {
          throw new AppError("INTERNAL_ERROR", { cause: usersQuery.error });
        }
        const users = (usersQuery.data ?? []).map((row) => {
          const roleRel = row.roles;
          return {
            id: row.id,
            username: typeof row.username === "string" && row.username.trim().length > 0 ? row.username.trim().toLowerCase() : String(row.email ?? row.id).split("@")[0]?.toLowerCase() || "user",
            email: row.email ?? null,
            fullNameEn: row.full_name_en,
            fullNameKm: row.full_name_km,
            phone: row.phone,
            roleId: row.role_id,
            roleKey: roleRel?.role_key ?? "cashier",
            roleNameEn: roleRel?.name_en ?? "Cashier",
            roleNameKm: roleRel?.name_km ?? "\u17A2\u17D2\u1793\u1780\u1782\u17B7\u178F\u179B\u17BB\u1799",
            isActive: row.is_active,
            preferredLocale: row.preferred_locale,
            preferredTheme: row.preferred_theme
          };
        });
        res.json({ ok: true, users });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/users",
    requireAuthAndPermission("users.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(createUserSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: roleRow, error: roleError }, { data: existingUsername, error: usernameErr }] = await Promise.all([
          adminClient.from("roles").select("id, role_key, role_permissions(permissions(permission_key))").eq("id", body.roleId).single(),
          adminClient.from("user_profiles").select("id").eq("username", body.username).is("deleted_at", null).maybeSingle()
        ]);
        if (isMissingUsernameColumnError(usernameErr)) {
          throw new AppError("CONFIG_MISSING", {
            messages: {
              en: "Database migration 0008_username_login.sql must be applied before creating username users.",
              km: "\u179F\u17BC\u1798\u178A\u17C6\u178E\u17BE\u179A\u1780\u17B6\u179A SQL Migration 0008_username_login.sql \u179B\u17BE Supabase \u1787\u17B6\u1798\u17BB\u1793\u179F\u17B7\u1793\u17D4"
            }
          });
        }
        if (roleError || !roleRow) {
          throw new AppError("VALIDATION_FAILED", {
            details: { roleId: ["Invalid role"] }
          });
        }
        const targetRolePermissions = (roleRow.role_permissions ?? []).map((rp) => rp.permissions?.permission_key).filter((k) => Boolean(k));
        assertCanAssignRole({
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetRoleKey: roleRow.role_key,
          targetRolePermissions
        });
        if (existingUsername) {
          throw new AppError("CONFLICT_DUPLICATE", {
            messages: {
              en: "Username already exists.",
              km: "\u1788\u17D2\u1798\u17C4\u17C7\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB (Username) \u1793\u17C1\u17C7\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
            }
          });
        }
        const realEmail = normalizeOptionalEmail(body.email);
        const authEmail = realEmail ?? buildInternalAuthEmail();
        const { data: createdAuth, error: authError } = await adminClient.auth.admin.createUser({
          email: authEmail,
          password: body.password,
          email_confirm: true,
          user_metadata: {
            username: body.username,
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null
          }
        });
        if (authError || !createdAuth.user) {
          throw new AppError("CONFLICT_DUPLICATE", {
            messages: {
              en: authError?.message ?? "Username or email already exists.",
              km: "Username \u17AC\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u1793\u17C1\u17C7\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799 \u17AC\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1794\u1784\u17D2\u1780\u17BE\u178F\u1782\u178E\u1793\u17B8\u1794\u17B6\u1793\u1791\u17C1\u17D4"
            }
          });
        }
        const { error: profileError } = await adminClient.from("user_profiles").insert({
          id: createdAuth.user.id,
          username: body.username,
          email: realEmail,
          full_name_en: body.fullNameEn,
          full_name_km: body.fullNameKm || null,
          phone: body.phone || null,
          role_id: roleRow.id,
          is_active: true
        });
        if (profileError) {
          await adminClient.auth.admin.deleteUser(createdAuth.user.id);
          throw new AppError("INTERNAL_ERROR", { cause: profileError });
        }
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "users",
          recordId: createdAuth.user.id,
          afterValue: {
            username: body.username,
            email: realEmail,
            fullNameEn: body.fullNameEn,
            roleKey: roleRow.role_key
          }
        });
        res.status(201).json({ ok: true, userId: createdAuth.user.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.patch(
    "/users/:id",
    requireAuthAndPermission("users.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const targetId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateUserSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing, error: findError } = await adminClient.from("user_profiles").select(
          "id, username, email, full_name_en, full_name_km, phone, role_id, is_active, roles(role_key)"
        ).eq("id", targetId).is("deleted_at", null).single();
        if (findError || !existing) {
          throw new AppError("NOT_FOUND");
        }
        const existingRoleRel = existing.roles;
        const existingRoleKey = existingRoleRel?.role_key ?? "cashier";
        const roleChanged = Boolean(body.roleId && body.roleId !== existing.role_id);
        let nextRoleKey = existingRoleKey;
        let targetNextRolePermissions = [];
        if (roleChanged && body.roleId) {
          const { data: newRole, error: roleError } = await adminClient.from("roles").select("id, role_key, role_permissions(permissions(permission_key))").eq("id", body.roleId).single();
          if (roleError || !newRole) {
            throw new AppError("VALIDATION_FAILED", { details: { roleId: ["Invalid role"] } });
          }
          nextRoleKey = newRole.role_key;
          targetNextRolePermissions = (newRole.role_permissions ?? []).map((rp) => rp.permissions?.permission_key).filter((k) => Boolean(k));
        }
        assertCanModifyTargetUser({
          actorUserId: auth.userId,
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetUserId: targetId,
          targetCurrentRoleKey: existingRoleKey,
          targetNextRoleKey: nextRoleKey,
          targetNextRolePermissions,
          roleChanged
        });
        if (body.username && body.username !== existing.username) {
          const { data: dupUser } = await adminClient.from("user_profiles").select("id").eq("username", body.username).neq("id", targetId).is("deleted_at", null).maybeSingle();
          if (dupUser) {
            throw new AppError("CONFLICT_DUPLICATE", {
              messages: {
                en: "Username already exists.",
                km: "\u1788\u17D2\u1798\u17C4\u17C7\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB (Username) \u1793\u17C1\u17C7\u1798\u17B6\u1793\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
              }
            });
          }
        }
        const nextIsActive = body.isActive ?? existing.is_active;
        const activeAdmins = await countActiveAdmins();
        assertNotLastActiveAdmin({
          targetIsCurrentlyActiveAdmin: existingRoleKey === "admin" && existing.is_active,
          targetWillRemainActiveAdmin: nextRoleKey === "admin" && nextIsActive,
          totalActiveAdmins: activeAdmins
        });
        const nextEmail = body.email !== void 0 ? normalizeOptionalEmail(body.email) : existing.email;
        if (body.email !== void 0 && nextEmail !== (existing.email ?? null)) {
          if (nextEmail) {
            const { data: dupEmail } = await adminClient.from("user_profiles").select("id").eq("email", nextEmail).neq("id", targetId).is("deleted_at", null).maybeSingle();
            if (dupEmail) {
              throw new AppError("CONFLICT_DUPLICATE", {
                messages: {
                  en: "Email is already assigned to another user.",
                  km: "\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u1793\u17C1\u17C7\u178F\u17D2\u179A\u17BC\u179C\u1794\u17B6\u1793\u1794\u17D2\u179A\u17BE\u1794\u17D2\u179A\u17B6\u179F\u17CB\u178A\u17C4\u1799\u1782\u178E\u1793\u17B8\u1795\u17D2\u179F\u17C1\u1784\u179A\u17BD\u1785\u17A0\u17BE\u1799\u17D4"
                }
              });
            }
          }
          const { error: authEmailErr } = await adminClient.auth.admin.updateUserById(targetId, {
            email: nextEmail ?? buildInternalAuthEmail(),
            email_confirm: true
          });
          if (authEmailErr) {
            throw new AppError("CONFLICT_DUPLICATE", {
              messages: {
                en: authEmailErr.message,
                km: "\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1792\u17D2\u179C\u17BE\u1794\u1785\u17D2\u1785\u17BB\u1794\u17D2\u1794\u1793\u17D2\u1793\u1797\u17B6\u1796\u17A2\u17CA\u17B8\u1798\u17C2\u179B\u1782\u178E\u1793\u17B8\u1794\u17B6\u1793\u1791\u17C1\u17D4"
              }
            });
          }
        }
        const patch = {};
        if (body.username !== void 0) patch.username = body.username;
        if (body.email !== void 0) patch.email = nextEmail;
        if (body.fullNameEn !== void 0) patch.full_name_en = body.fullNameEn;
        if (body.fullNameKm !== void 0) patch.full_name_km = body.fullNameKm;
        if (body.phone !== void 0) patch.phone = body.phone;
        if (body.roleId !== void 0) patch.role_id = body.roleId;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        if (body.preferredLocale !== void 0) patch.preferred_locale = body.preferredLocale;
        if (body.preferredTheme !== void 0) patch.preferred_theme = body.preferredTheme;
        const { error: updateError } = await adminClient.from("user_profiles").update(patch).eq("id", targetId);
        if (updateError) {
          throw new AppError("INTERNAL_ERROR", { cause: updateError });
        }
        if (body.isActive === false) {
          await adminClient.from("user_sessions").update({
            revoked_at: (/* @__PURE__ */ new Date()).toISOString(),
            revoked_by: auth.userId
          }).eq("user_id", targetId).is("revoked_at", null);
          await adminClient.auth.admin.updateUserById(targetId, {
            ban_duration: "876000h"
          });
        } else if (body.isActive === true && !existing.is_active) {
          await adminClient.auth.admin.updateUserById(targetId, {
            ban_duration: "none"
          });
        }
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "UPDATE",
          module: "users",
          recordId: targetId,
          beforeValue: {
            username: existing.username,
            email: existing.email,
            roleKey: existingRoleKey,
            isActive: existing.is_active,
            fullNameEn: existing.full_name_en
          },
          afterValue: {
            username: body.username ?? existing.username,
            email: nextEmail,
            roleKey: nextRoleKey,
            isActive: nextIsActive,
            fullNameEn: body.fullNameEn ?? existing.full_name_en
          }
        });
        invalidateAuthCache(targetId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/users/:id/reset-password",
    requireAuthAndPermission("users.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const targetId = requireUuidParam(req.params.id);
        const body = parseWithAppError(adminResetPasswordSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        let existing = null;
        let findErr = null;
        const primaryFind = await adminClient.from("user_profiles").select("id, username, roles(role_key)").eq("id", targetId).is("deleted_at", null).single();
        if (isMissingUsernameColumnError(primaryFind.error)) {
          const legacyFind = await adminClient.from("user_profiles").select("id, email, roles(role_key)").eq("id", targetId).is("deleted_at", null).single();
          findErr = legacyFind.error;
          if (legacyFind.data) {
            const roleRel = legacyFind.data.roles;
            existing = {
              id: legacyFind.data.id,
              username: deriveBaseUsernameFromEmail(legacyFind.data.email, legacyFind.data.id),
              roleKey: roleRel?.role_key ?? "cashier"
            };
          }
        } else {
          findErr = primaryFind.error;
          if (primaryFind.data) {
            const roleRel = primaryFind.data.roles;
            existing = {
              id: primaryFind.data.id,
              username: primaryFind.data.username,
              roleKey: roleRel?.role_key ?? "cashier"
            };
          }
        }
        if (findErr || !existing) {
          throw new AppError("NOT_FOUND");
        }
        assertCanResetTargetPassword({
          actorRoleKey: auth.profile.roleKey,
          targetRoleKey: existing.roleKey
        });
        const { error: resetErr } = await adminClient.auth.admin.updateUserById(targetId, {
          password: body.newPassword
        });
        if (resetErr) {
          const msg = (resetErr.message ?? "").toLowerCase();
          const code = resetErr.code ?? "";
          logger.warn("users", "admin_reset_password_failed", {
            targetId,
            status: resetErr.status ?? null,
            code,
            message: resetErr.message
          });
          if (msg.includes("password") || msg.includes("weak") || msg.includes("character") || resetErr.status === 422 || resetErr.status === 400) {
            throw new AppError("VALIDATION_FAILED", {
              messages: {
                en: resetErr.message || "New password does not meet Supabase password policy.",
                km: formatSupabaseAuthError(
                  resetErr.message || "Password rejected by Supabase policy",
                  "km",
                  code || "weak_password"
                )
              },
              cause: resetErr
            });
          }
          throw new AppError("INTERNAL_ERROR", { cause: resetErr });
        }
        const { error: revokeErr } = await adminClient.from("user_sessions").update({
          revoked_at: (/* @__PURE__ */ new Date()).toISOString(),
          revoked_by: auth.userId
        }).eq("user_id", targetId).is("revoked_at", null);
        if (revokeErr) {
          logger.warn("users", "admin_reset_session_revoke_failed", {
            targetId,
            message: revokeErr.message
          });
        }
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "PASSWORD_CHANGE",
          module: "users",
          recordId: targetId,
          afterValue: {
            username: existing.username,
            resetByAdmin: true,
            sessionsRevoked: !revokeErr
          }
        });
        invalidateAuthCache(targetId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/roles",
    requireAuthAndPermission(),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("roles").select(
          "id, role_key, name_en, name_km, description_en, description_km, is_system_role, is_active, role_permissions(permissions(permission_key))"
        ).order("is_system_role", { ascending: false }).order("name_en", { ascending: true });
        if (error) {
          throw new AppError("INTERNAL_ERROR", { cause: error });
        }
        const roles = (data ?? []).map((row) => {
          const rpRows = row.role_permissions ?? [];
          const permissions = rpRows.map((rp) => rp.permissions?.permission_key).filter((k) => Boolean(k));
          return {
            id: row.id,
            roleKey: row.role_key,
            nameEn: row.name_en,
            nameKm: row.name_km,
            descriptionEn: row.description_en,
            descriptionKm: row.description_km,
            isSystemRole: row.is_system_role,
            isActive: row.is_active,
            permissions
          };
        });
        res.json({ ok: true, roles });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/roles",
    requireAuthAndPermission("roles.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(createRoleSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: created, error } = await adminClient.from("roles").insert({
          role_key: body.roleKey,
          name_en: body.nameEn,
          name_km: body.nameKm,
          description_en: body.descriptionEn || null,
          description_km: body.descriptionKm || null,
          is_system_role: false,
          is_active: true
        }).select("id").single();
        if (error || !created) {
          throw new AppError("CONFLICT_DUPLICATE");
        }
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "roles",
          recordId: created.id,
          afterValue: body
        });
        res.status(201).json({ ok: true, roleId: created.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.put(
    "/roles/:id/permissions",
    requireAuthAndPermission("roles.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const roleId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateRolePermissionsSchema, req.body);
        const validKeys = new Set(PERMISSION_CATALOG.map((p) => p.key));
        const requestedKeys = Array.from(
          new Set(body.permissionKeys.filter((k) => validKeys.has(k)))
        );
        const adminClient = createServerAdminSupabaseClient();
        const { data: roleRow, error: roleError } = await adminClient.from("roles").select("id, role_key").eq("id", roleId).single();
        if (roleError || !roleRow) {
          throw new AppError("NOT_FOUND");
        }
        const [{ data: permRows, error: permError }, { data: prevPerms, error: prevPermsError }] = await Promise.all([
          adminClient.from("permissions").select("id, permission_key").in("permission_key", requestedKeys.length > 0 ? requestedKeys : ["__none__"]),
          adminClient.from("role_permissions").select("permission_id, permissions(permission_key)").eq("role_id", roleId)
        ]);
        if (permError || prevPermsError) {
          throw new AppError("INTERNAL_ERROR", { cause: permError ?? prevPermsError });
        }
        const existingRolePermissions = (prevPerms ?? []).map((r) => r.permissions?.permission_key).filter((k) => Boolean(k));
        assertCanModifyRolePermissions({
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetRoleKey: roleRow.role_key,
          existingRolePermissions,
          requestedRolePermissions: requestedKeys
        });
        if (roleRow.role_key === "admin" && (!requestedKeys.includes("roles.manage") || !requestedKeys.includes("users.manage"))) {
          throw new AppError("LAST_ADMIN_PROTECTED");
        }
        const prevPermissionIds = (prevPerms ?? []).map((r) => r.permission_id).filter((id) => typeof id === "string" && id.length > 0);
        const desiredPermissionIds = (permRows ?? []).map((p) => p.id);
        const { toAdd, toRemove } = planRolePermissionDiff(prevPermissionIds, desiredPermissionIds);
        if (toAdd.length > 0) {
          const inserts = toAdd.map((permissionId) => ({
            role_id: roleId,
            permission_id: permissionId
          }));
          const { error: insertError } = await adminClient.from("role_permissions").insert(inserts);
          if (insertError) {
            throw new AppError("INTERNAL_ERROR", { cause: insertError });
          }
        }
        if (toRemove.length > 0) {
          const { error: deleteError } = await adminClient.from("role_permissions").delete().eq("role_id", roleId).in("permission_id", toRemove);
          if (deleteError) {
            if (toAdd.length > 0) {
              await adminClient.from("role_permissions").delete().eq("role_id", roleId).in("permission_id", toAdd);
            }
            throw new AppError("INTERNAL_ERROR", { cause: deleteError });
          }
        }
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "PERMISSION_CHANGE",
          module: "roles",
          recordId: roleId,
          beforeValue: existingRolePermissions,
          afterValue: requestedKeys
        });
        invalidateAuthCache();
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/users/:id/overrides",
    requireAuthAndPermission("roles.manage"),
    async (req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("user_permission_overrides").select("effect, reason, permissions(permission_key)").eq("user_id", req.params.id);
        if (error) {
          throw new AppError("INTERNAL_ERROR", { cause: error });
        }
        const overrides = (data ?? []).map((row) => {
          const perm = row.permissions;
          if (!perm?.permission_key) return null;
          return {
            permissionKey: perm.permission_key,
            effect: row.effect,
            reason: row.reason
          };
        }).filter(Boolean);
        res.json({ ok: true, overrides });
      } catch (error) {
        next(error);
      }
    }
  );
  router.put(
    "/users/:id/overrides",
    requireAuthAndPermission("roles.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const targetUserId = requireUuidParam(req.params.id);
        const body = parseWithAppError(upsertUserOverrideSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: targetUser, error: targetErr }, { data: permRow }] = await Promise.all([
          adminClient.from("user_profiles").select("id, roles(role_key)").eq("id", targetUserId).is("deleted_at", null).single(),
          adminClient.from("permissions").select("id").eq("permission_key", body.permissionKey).single()
        ]);
        if (targetErr || !targetUser) {
          throw new AppError("NOT_FOUND");
        }
        if (!permRow) {
          throw new AppError("VALIDATION_FAILED", {
            details: { permissionKey: ["Unknown permission key"] }
          });
        }
        const targetRoleRel = targetUser.roles;
        const targetRoleKey = targetRoleRel?.role_key ?? "cashier";
        assertCanUpsertUserOverride({
          actorUserId: auth.userId,
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetUserId,
          targetRoleKey,
          permissionKey: body.permissionKey,
          effect: body.effect
        });
        if (body.effect === "INHERIT") {
          await adminClient.from("user_permission_overrides").delete().eq("user_id", targetUserId).eq("permission_id", permRow.id);
        } else {
          const { error: upsertError } = await adminClient.from("user_permission_overrides").upsert(
            {
              user_id: targetUserId,
              permission_id: permRow.id,
              effect: body.effect,
              reason: body.reason ?? null,
              granted_by: auth.userId
            },
            { onConflict: "user_id,permission_id" }
          );
          if (upsertError) {
            throw new AppError("INTERNAL_ERROR", { cause: upsertError });
          }
        }
        await writeAuditLog({
          actorUserId: auth.userId,
          action: "PERMISSION_CHANGE",
          module: "user_overrides",
          recordId: targetUserId,
          afterValue: {
            permissionKey: body.permissionKey,
            effect: body.effect
          }
        });
        invalidateAuthCache(targetUserId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/audit-logs",
    requireAuthAndPermission("audit.view"),
    async (req, res, next) => {
      try {
        const queryParams = parseWithAppError(paginationSchema, req.query);
        const moduleFilter = typeof req.query.module === "string" && req.query.module.trim().length > 0 ? req.query.module.trim() : null;
        const actionFilter = typeof req.query.action === "string" && req.query.action.trim().length > 0 ? req.query.action.trim() : null;
        const actorUserIdFilter = typeof req.query.actorUserId === "string" && req.query.actorUserId.trim().length > 0 ? requireUuidParam(req.query.actorUserId.trim()) : null;
        const fromDate = typeof req.query.from === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from.trim()) ? `${req.query.from.trim()}T00:00:00.000Z` : null;
        const toDate = typeof req.query.to === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to.trim()) ? `${req.query.to.trim()}T23:59:59.999Z` : null;
        const searchTerm = typeof req.query.q === "string" && req.query.q.trim().length > 0 ? req.query.q.trim().toLowerCase() : null;
        const adminClient = createServerAdminSupabaseClient();
        const from = (queryParams.page - 1) * queryParams.pageSize;
        const to = from + queryParams.pageSize - 1;
        const buildAuditQuery = (includeUsername) => {
          let q = adminClient.from("audit_logs").select(
            includeUsername ? "id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(username, email)" : "id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(email)",
            { count: "exact" }
          ).order("created_at", { ascending: false });
          if (moduleFilter) q = q.eq("module", moduleFilter);
          if (actionFilter) q = q.eq("action", actionFilter);
          if (actorUserIdFilter) q = q.eq("actor_user_id", actorUserIdFilter);
          if (fromDate) q = q.gte("created_at", fromDate);
          if (toDate) q = q.lte("created_at", toDate);
          if (searchTerm) {
            q = q.range(0, 299);
          } else {
            q = q.range(from, to);
          }
          return q;
        };
        let auditRes = await buildAuditQuery(true);
        if (isMissingUsernameColumnError(auditRes.error)) {
          auditRes = await buildAuditQuery(false);
        }
        const { data, count, error } = auditRes;
        if (error) {
          throw new AppError("INTERNAL_ERROR", { cause: error });
        }
        const mapped = (data ?? []).map((row) => {
          const actor = row.user_profiles;
          const actorLabel = actor?.username ? `@${actor.username}` : actor?.email ?? null;
          return {
            id: row.id,
            actorUserId: row.actor_user_id,
            actorEmail: actorLabel,
            action: row.action,
            module: row.module,
            recordId: row.record_id,
            beforeValue: row.before_value,
            afterValue: row.after_value,
            metadata: row.metadata ?? {},
            createdAt: row.created_at
          };
        });
        let logs = mapped;
        let totalCount = count ?? 0;
        if (searchTerm) {
          const filtered = mapped.filter((log) => {
            const hay = [
              log.actorEmail ?? "",
              log.module,
              log.action,
              log.recordId,
              JSON.stringify(log.beforeValue ?? ""),
              JSON.stringify(log.afterValue ?? "")
            ].join(" ").toLowerCase();
            return hay.includes(searchTerm);
          });
          totalCount = filtered.length;
          logs = filtered.slice(from, to + 1);
        }
        res.json({
          ok: true,
          logs,
          total: totalCount,
          page: queryParams.page,
          pageSize: queryParams.pageSize
        });
      } catch (error) {
        next(error);
      }
    }
  );
  return router;
}

// src/modules/catalog/routes.ts
import { Router as Router3 } from "express";

// src/lib/utils/barcode.ts
function computeEan13CheckDigit(twelveDigits) {
  if (!/^\d{12}$/.test(twelveDigits)) {
    throw new Error("EAN-13 base must contain exactly 12 numeric digits");
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(twelveDigits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const mod = sum % 10;
  return String((10 - mod) % 10);
}
function isValidBarcodeFormat(value) {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < 4 || trimmed.length > 48) {
    return false;
  }
  if (/^\d{13}$/.test(trimmed)) {
    return computeEan13CheckDigit(trimmed.slice(0, 12)) === trimmed[12];
  }
  return /^[A-Za-z0-9\-_.\/]+$/.test(trimmed);
}
function buildInternalEan13Barcode(seedDigits) {
  const randomNine = seedDigits && /^\d{9}$/.test(seedDigits) ? seedDigits : String(Math.floor(1e8 + Math.random() * 899999999));
  const base12 = `200${randomNine}`;
  return `${base12}${computeEan13CheckDigit(base12)}`;
}

// src/modules/catalog/routes.ts
function createPhase3CatalogRouter() {
  const router = Router3();
  router.get(
    "/catalog/meta",
    requireAuthAndPermission("products.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [brandsRes, categoriesRes, colorsRes, sizesRes, skuRes, locationsRes, whRes] = await Promise.all([
          adminClient.from("brands").select("*").order("name_en", { ascending: true }),
          adminClient.from("categories").select("*").order("name_en", { ascending: true }),
          adminClient.from("colors").select("*").order("name_en", { ascending: true }),
          adminClient.from("sizes").select("*").order("sort_order", { ascending: true }),
          adminClient.from("sku_settings").select("*").eq("id", 1).single(),
          adminClient.from("warehouse_locations").select("*").order("location_code", { ascending: true }),
          adminClient.from("warehouses").select("id, code, name_en, name_km").eq("code", "WH-MAIN").single()
        ]);
        if (brandsRes.error) throw mapPostgresError(brandsRes.error);
        if (categoriesRes.error) throw mapPostgresError(categoriesRes.error);
        if (colorsRes.error) throw mapPostgresError(colorsRes.error);
        if (sizesRes.error) throw mapPostgresError(sizesRes.error);
        res.json({
          ok: true,
          warehouse: whRes.data,
          skuSettings: skuRes.data ? {
            defaultProductPrefix: skuRes.data.default_product_prefix,
            numericDigitLength: skuRes.data.numeric_digit_length,
            variantSeparator: skuRes.data.variant_separator,
            nextSequenceNumber: Number(skuRes.data.next_sequence_number)
          } : null,
          brands: (brandsRes.data ?? []).map((b) => ({
            id: b.id,
            code: b.code,
            nameEn: b.name_en,
            nameKm: b.name_km,
            descriptionEn: b.description_en,
            descriptionKm: b.description_km,
            isActive: b.is_active
          })),
          categories: (categoriesRes.data ?? []).map((c) => ({
            id: c.id,
            code: c.code,
            skuPrefix: c.sku_prefix,
            parentId: c.parent_id,
            nameEn: c.name_en,
            nameKm: c.name_km,
            isActive: c.is_active
          })),
          colors: (colorsRes.data ?? []).map((c) => ({
            id: c.id,
            code: c.code,
            nameEn: c.name_en,
            nameKm: c.name_km,
            hexCode: c.hex_code,
            isActive: c.is_active
          })),
          sizes: (sizesRes.data ?? []).map((s) => ({
            id: s.id,
            code: s.code,
            nameEn: s.name_en,
            nameKm: s.name_km,
            sortOrder: s.sort_order,
            isActive: s.is_active
          })),
          locations: (locationsRes.data ?? []).map((l) => ({
            id: l.id,
            warehouseId: l.warehouse_id,
            locationCode: l.location_code,
            rack: l.rack,
            shelf: l.shelf,
            bin: l.bin,
            maxPcsCapacity: l.max_pcs_capacity,
            maxVolumeCm3: l.max_volume_cm3 ? Number(l.max_volume_cm3) : null,
            maxWeightKg: l.max_weight_kg ? Number(l.max_weight_kg) : null,
            isActive: l.is_active
          }))
        });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/catalog/brands",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(brandCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("brands").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          description_en: body.descriptionEn || null,
          description_km: body.descriptionKm || null,
          is_active: body.isActive
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "brands",
          recordId: data.id,
          afterValue: body
        });
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.patch(
    "/catalog/brands/:id",
    requireAuthAndPermission("products.edit"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(brandUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const patch = {};
        if (body.code !== void 0) patch.code = body.code.toUpperCase();
        if (body.nameEn !== void 0) patch.name_en = body.nameEn;
        if (body.nameKm !== void 0) patch.name_km = body.nameKm;
        if (body.descriptionEn !== void 0) patch.description_en = body.descriptionEn || null;
        if (body.descriptionKm !== void 0) patch.description_km = body.descriptionKm || null;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { error } = await adminClient.from("brands").update(patch).eq("id", id);
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "UPDATE",
          module: "brands",
          recordId: id,
          afterValue: patch
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/catalog/categories",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(categoryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("categories").insert({
          code: body.code.toUpperCase(),
          sku_prefix: body.skuPrefix.toUpperCase(),
          parent_id: body.parentId ?? null,
          name_en: body.nameEn,
          name_km: body.nameKm,
          is_active: body.isActive
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "categories",
          recordId: data.id,
          afterValue: body
        });
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.patch(
    "/catalog/categories/:id",
    requireAuthAndPermission("products.edit"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(categoryUpdateSchema, req.body);
        if (body.parentId === id) {
          throw new AppError("VALIDATION_FAILED", {
            details: { parentId: ["Category cannot be its own parent"] }
          });
        }
        const adminClient = createServerAdminSupabaseClient();
        const patch = {};
        if (body.code !== void 0) patch.code = body.code.toUpperCase();
        if (body.skuPrefix !== void 0) patch.sku_prefix = body.skuPrefix.toUpperCase();
        if (body.parentId !== void 0) patch.parent_id = body.parentId;
        if (body.nameEn !== void 0) patch.name_en = body.nameEn;
        if (body.nameKm !== void 0) patch.name_km = body.nameKm;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { error } = await adminClient.from("categories").update(patch).eq("id", id);
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "UPDATE",
          module: "categories",
          recordId: id,
          afterValue: patch
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.delete(
    "/catalog/categories/:id",
    requireAuthAndPermission("products.delete"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ count: prodCount }, { count: childCount }] = await Promise.all([
          adminClient.from("products").select("id", { count: "exact", head: true }).eq("category_id", id),
          adminClient.from("categories").select("id", { count: "exact", head: true }).eq("parent_id", id)
        ]);
        if ((prodCount ?? 0) > 0 || (childCount ?? 0) > 0) {
          throw new AppError("REFERENCED_RECORD_PROTECTED");
        }
        const { error } = await adminClient.from("categories").delete().eq("id", id);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/catalog/colors",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(colorCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("colors").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          hex_code: body.hexCode || null
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/catalog/sizes",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(sizeCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("sizes").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          sort_order: body.sortOrder
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.patch(
    "/catalog/sku-settings",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(skuSettingsUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient.from("sku_settings").update({
          default_product_prefix: body.defaultProductPrefix.toUpperCase(),
          numeric_digit_length: body.numericDigitLength,
          variant_separator: body.variantSeparator
        }).eq("id", 1);
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "SETTINGS_CHANGE",
          module: "sku_settings",
          recordId: "1",
          afterValue: body
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/catalog/sku-generate",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const entityType = req.body?.entityType === "VARIANT" ? "VARIANT" : "PRODUCT";
        const { data, error } = await adminClient.rpc("generate_next_sku", {
          p_entity_type: entityType,
          p_category_prefix: typeof req.body?.categoryPrefix === "string" ? req.body.categoryPrefix : null,
          p_color_code: typeof req.body?.colorCode === "string" ? req.body.colorCode : null,
          p_size_code: typeof req.body?.sizeCode === "string" ? req.body.sizeCode : null,
          p_product_sku: typeof req.body?.productSku === "string" ? req.body.productSku : null
        });
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, sku: String(data) });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/products",
    requireAuthAndPermission("products.view"),
    async (req, res, next) => {
      try {
        const query = parseWithAppError(paginationSchema, req.query);
        const categoryId = typeof req.query.categoryId === "string" && req.query.categoryId ? req.query.categoryId : null;
        const brandId = typeof req.query.brandId === "string" && req.query.brandId ? req.query.brandId : null;
        const activeFilter = req.query.isActive === "true" ? true : req.query.isActive === "false" ? false : null;
        const adminClient = createServerAdminSupabaseClient();
        const from = (query.page - 1) * query.pageSize;
        const to = from + query.pageSize - 1;
        let q = adminClient.from("products").select(
          "*, categories(name_en, name_km), brands(name_en, name_km), product_variants(id, sku, is_active, min_stock_pcs, color_id, size_id, image_url, current_wac_usd, location_override_id, colors(code, name_en, name_km, hex_code), sizes(code, name_en, name_km))",
          { count: "exact" }
        ).order("created_at", { ascending: false }).range(from, to);
        if (categoryId) q = q.eq("category_id", categoryId);
        if (brandId) q = q.eq("brand_id", brandId);
        if (activeFilter !== null) q = q.eq("is_active", activeFilter);
        if (query.search) {
          const s = query.search.replace(/[%_,()]/g, "");
          q = q.or(`sku.ilike.%${s}%,barcode.ilike.%${s}%,name_en.ilike.%${s}%,name_km.ilike.%${s}%`);
        }
        const [{ data, count, error }, { data: balances }] = await Promise.all([
          q,
          adminClient.from("inventory_balances").select("variant_id, quantity_pcs").eq("stock_condition", "AVAILABLE")
        ]);
        if (error) throw mapPostgresError(error);
        const stockByVariant = /* @__PURE__ */ new Map();
        for (const b of balances ?? []) {
          stockByVariant.set(b.variant_id, (stockByVariant.get(b.variant_id) ?? 0) + b.quantity_pcs);
        }
        const products = (data ?? []).map((p) => {
          const catRel = p.categories;
          const brandRel = p.brands;
          const rawVariants = p.product_variants ?? [];
          const variants = rawVariants.map((v) => {
            const cRel = v.colors;
            const sRel = v.sizes;
            const vid = String(v.id);
            return {
              id: vid,
              productId: p.id,
              colorId: String(v.color_id),
              colorCode: cRel?.code,
              colorNameEn: cRel?.name_en,
              colorNameKm: cRel?.name_km,
              colorHex: cRel?.hex_code ?? null,
              sizeId: String(v.size_id),
              sizeCode: sRel?.code,
              sizeNameEn: sRel?.name_en,
              sizeNameKm: sRel?.name_km,
              sku: String(v.sku),
              imageUrl: v.image_url ?? null,
              minStockPcs: Number(v.min_stock_pcs ?? 0),
              locationOverrideId: v.location_override_id ?? null,
              currentWacUsd: Number(v.current_wac_usd ?? 0),
              isActive: Boolean(v.is_active),
              totalAvailablePcs: stockByVariant.get(vid) ?? 0
            };
          });
          const totalAvailablePcs = variants.reduce((acc, v) => acc + (v.totalAvailablePcs ?? 0), 0);
          return {
            id: p.id,
            sku: p.sku,
            barcode: p.barcode,
            nameEn: p.name_en,
            nameKm: p.name_km,
            descriptionEn: p.description_en,
            descriptionKm: p.description_km,
            categoryId: p.category_id,
            categoryNameEn: catRel?.name_en,
            categoryNameKm: catRel?.name_km,
            brandId: p.brand_id,
            brandNameEn: brandRel?.name_en ?? null,
            brandNameKm: brandRel?.name_km ?? null,
            retailPriceUsd: Number(p.retail_price_usd),
            retailPriceKhr: Number(p.retail_price_khr),
            wholesalePriceUsd: Number(p.wholesale_price_usd),
            wholesalePriceKhr: Number(p.wholesale_price_khr),
            weightKg: p.weight_kg !== null ? Number(p.weight_kg) : null,
            lengthCm: p.length_cm !== null ? Number(p.length_cm) : null,
            widthCm: p.width_cm !== null ? Number(p.width_cm) : null,
            heightCm: p.height_cm !== null ? Number(p.height_cm) : null,
            volumeCm3: p.volume_cm3 !== null ? Number(p.volume_cm3) : null,
            defaultLocationId: p.default_location_id,
            isActive: p.is_active,
            variants,
            variantCount: variants.length,
            totalAvailablePcs
          };
        });
        res.json({ ok: true, products, total: count ?? 0, page: query.page, pageSize: query.pageSize });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/products",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(productCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        if (body.barcode && !isValidBarcodeFormat(body.barcode)) {
          throw new AppError("VALIDATION_FAILED", {
            details: { barcode: ["Invalid barcode format or EAN-13 check digit"] }
          });
        }
        const { data: catRow } = await adminClient.from("categories").select("id, sku_prefix").eq("id", body.categoryId).single();
        if (!catRow) {
          throw new AppError("VALIDATION_FAILED", { details: { categoryId: ["Invalid category"] } });
        }
        let resolvedSku = body.sku?.trim().toUpperCase() ?? "";
        if (resolvedSku) {
          const { data: priorSku } = await adminClient.from("issued_sku_registry").select("sku").eq("sku", resolvedSku).maybeSingle();
          if (priorSku) {
            throw new AppError("CONFLICT_DUPLICATE", {
              messages: {
                en: "SKU has already been issued and retired SKUs cannot be reused.",
                km: "\u179B\u17C1\u1781\u1780\u17BC\u178A SKU \u1793\u17C1\u17C7\u1792\u17D2\u179B\u17B6\u1794\u17CB\u1794\u17B6\u1793\u1794\u17D2\u179A\u17BE\u179A\u17BD\u1785\u17A0\u17BE\u1799 \u1793\u17B7\u1784\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1794\u17D2\u179A\u17BE\u17A1\u17BE\u1784\u179C\u17B7\u1789\u1794\u17B6\u1793\u1791\u17C1\u17D4"
              }
            });
          }
        } else {
          const { data: genSku, error: skuErr } = await adminClient.rpc("generate_next_sku", {
            p_entity_type: "PRODUCT",
            p_category_prefix: catRow.sku_prefix
          });
          if (skuErr || !genSku) throw mapPostgresError(skuErr);
          resolvedSku = String(genSku);
        }
        const computedVolume = body.volumeCm3 ?? (body.lengthCm != null && body.widthCm != null && body.heightCm != null ? Number((body.lengthCm * body.widthCm * body.heightCm).toFixed(2)) : null);
        const { data: inserted, error } = await adminClient.from("products").insert({
          sku: resolvedSku,
          barcode: body.barcode?.trim() || null,
          name_en: body.nameEn,
          name_km: body.nameKm,
          description_en: body.descriptionEn || null,
          description_km: body.descriptionKm || null,
          category_id: body.categoryId,
          brand_id: body.brandId || null,
          retail_price_usd: body.retailPriceUsd,
          retail_price_khr: body.retailPriceKhr,
          wholesale_price_usd: body.wholesalePriceUsd,
          wholesale_price_khr: body.wholesalePriceKhr,
          weight_kg: body.weightKg ?? null,
          length_cm: body.lengthCm ?? null,
          width_cm: body.widthCm ?? null,
          height_cm: body.heightCm ?? null,
          volume_cm3: computedVolume,
          default_location_id: body.defaultLocationId || null,
          is_active: body.isActive,
          created_by: auth.userId,
          updated_by: auth.userId
        }).select("id, sku").single();
        if (error || !inserted) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "products",
          recordId: inserted.id,
          afterValue: { sku: inserted.sku, nameEn: body.nameEn, barcode: body.barcode || null }
        });
        res.status(201).json({ ok: true, id: inserted.id, sku: inserted.sku });
      } catch (error) {
        next(error);
      }
    }
  );
  router.patch(
    "/products/:id",
    requireAuthAndPermission("products.edit"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const productId = requireUuid(req.params.id);
        const body = parseWithAppError(productUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing, error: findErr } = await adminClient.from("products").select("*").eq("id", productId).single();
        if (findErr || !existing) throw new AppError("NOT_FOUND");
        if (body.barcode && !isValidBarcodeFormat(body.barcode)) {
          throw new AppError("VALIDATION_FAILED", {
            details: { barcode: ["Invalid barcode format or EAN-13 check digit"] }
          });
        }
        if (body.sku && body.sku.trim().toUpperCase() !== existing.sku) {
          const nextSku = body.sku.trim().toUpperCase();
          const { data: priorSku } = await adminClient.from("issued_sku_registry").select("sku").eq("sku", nextSku).maybeSingle();
          if (priorSku) {
            throw new AppError("CONFLICT_DUPLICATE");
          }
        }
        const patch = { updated_by: auth.userId };
        if (body.sku !== void 0 && body.sku) patch.sku = body.sku.trim().toUpperCase();
        if (body.barcode !== void 0) patch.barcode = body.barcode?.trim() || null;
        if (body.nameEn !== void 0) patch.name_en = body.nameEn;
        if (body.nameKm !== void 0) patch.name_km = body.nameKm;
        if (body.descriptionEn !== void 0) patch.description_en = body.descriptionEn || null;
        if (body.descriptionKm !== void 0) patch.description_km = body.descriptionKm || null;
        if (body.categoryId !== void 0) patch.category_id = body.categoryId;
        if (body.brandId !== void 0) patch.brand_id = body.brandId || null;
        if (body.retailPriceUsd !== void 0) patch.retail_price_usd = body.retailPriceUsd;
        if (body.retailPriceKhr !== void 0) patch.retail_price_khr = body.retailPriceKhr;
        if (body.wholesalePriceUsd !== void 0) patch.wholesale_price_usd = body.wholesalePriceUsd;
        if (body.wholesalePriceKhr !== void 0) patch.wholesale_price_khr = body.wholesalePriceKhr;
        if (body.weightKg !== void 0) patch.weight_kg = body.weightKg;
        if (body.lengthCm !== void 0) patch.length_cm = body.lengthCm;
        if (body.widthCm !== void 0) patch.width_cm = body.widthCm;
        if (body.heightCm !== void 0) patch.height_cm = body.heightCm;
        if (body.volumeCm3 !== void 0) patch.volume_cm3 = body.volumeCm3;
        if (body.defaultLocationId !== void 0) patch.default_location_id = body.defaultLocationId || null;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { error } = await adminClient.from("products").update(patch).eq("id", productId);
        if (error) throw mapPostgresError(error);
        const priceChanged = body.retailPriceUsd !== void 0 || body.retailPriceKhr !== void 0 || body.wholesalePriceUsd !== void 0 || body.wholesalePriceKhr !== void 0;
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: priceChanged ? "PRICE_CHANGE" : "UPDATE",
          module: "products",
          recordId: productId,
          beforeValue: {
            retailPriceUsd: existing.retail_price_usd,
            wholesalePriceUsd: existing.wholesale_price_usd,
            isActive: existing.is_active
          },
          afterValue: patch
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/products/:id/variants",
    requireAuthAndPermission("products.create"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const productId = requireUuid(req.params.id);
        const body = parseWithAppError(variantCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: prod }, { data: clr }, { data: sz }] = await Promise.all([
          adminClient.from("products").select("id, sku").eq("id", productId).single(),
          adminClient.from("colors").select("id, code").eq("id", body.colorId).single(),
          adminClient.from("sizes").select("id, code").eq("id", body.sizeId).single()
        ]);
        if (!prod || !clr || !sz) {
          throw new AppError("NOT_FOUND");
        }
        let resolvedSku = body.sku?.trim().toUpperCase() ?? "";
        if (resolvedSku) {
          const { data: priorSku } = await adminClient.from("issued_sku_registry").select("sku").eq("sku", resolvedSku).maybeSingle();
          if (priorSku) {
            throw new AppError("CONFLICT_DUPLICATE");
          }
        } else {
          const { data: genSku, error: skuErr } = await adminClient.rpc("generate_next_sku", {
            p_entity_type: "VARIANT",
            p_product_sku: prod.sku,
            p_color_code: clr.code,
            p_size_code: sz.code
          });
          if (skuErr || !genSku) throw mapPostgresError(skuErr);
          resolvedSku = String(genSku);
        }
        const { data: inserted, error } = await adminClient.from("product_variants").insert({
          product_id: productId,
          color_id: body.colorId,
          size_id: body.sizeId,
          sku: resolvedSku,
          image_url: body.imageUrl || null,
          min_stock_pcs: body.minStockPcs,
          weight_kg_override: body.weightKgOverride ?? null,
          length_cm_override: body.lengthCmOverride ?? null,
          width_cm_override: body.widthCmOverride ?? null,
          height_cm_override: body.heightCmOverride ?? null,
          volume_cm3_override: body.volumeCm3Override ?? null,
          location_override_id: body.locationOverrideId || null,
          is_active: body.isActive
        }).select("id, sku").single();
        if (error || !inserted) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "product_variants",
          recordId: inserted.id,
          afterValue: { productId, sku: inserted.sku, colorId: body.colorId, sizeId: body.sizeId }
        });
        res.status(201).json({ ok: true, id: inserted.id, sku: inserted.sku });
      } catch (error) {
        next(error);
      }
    }
  );
  router.patch(
    "/variants/:id",
    requireAuthAndPermission("products.edit"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const variantId = requireUuid(req.params.id);
        const body = parseWithAppError(variantUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const patch = {};
        if (body.imageUrl !== void 0) patch.image_url = body.imageUrl || null;
        if (body.minStockPcs !== void 0) patch.min_stock_pcs = body.minStockPcs;
        if (body.weightKgOverride !== void 0) patch.weight_kg_override = body.weightKgOverride;
        if (body.lengthCmOverride !== void 0) patch.length_cm_override = body.lengthCmOverride;
        if (body.widthCmOverride !== void 0) patch.width_cm_override = body.widthCmOverride;
        if (body.heightCmOverride !== void 0) patch.height_cm_override = body.heightCmOverride;
        if (body.volumeCm3Override !== void 0) patch.volume_cm3_override = body.volumeCm3Override;
        if (body.locationOverrideId !== void 0) patch.location_override_id = body.locationOverrideId || null;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { error } = await adminClient.from("product_variants").update(patch).eq("id", variantId);
        if (error) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "UPDATE",
          module: "product_variants",
          recordId: variantId,
          afterValue: patch
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/barcode/generate",
    requireAuthAndPermission("products.create"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        for (let attempt = 0; attempt < 10; attempt++) {
          const candidate = buildInternalEan13Barcode();
          const { data } = await adminClient.from("products").select("id").eq("barcode", candidate).maybeSingle();
          if (!data) {
            res.json({ ok: true, barcode: candidate });
            return;
          }
        }
        throw new AppError("INTERNAL_ERROR");
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/barcode/templates",
    requireAuthAndPermission("products.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("barcode_label_templates").select("*").order("is_default", { ascending: false }).order("name", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          templates: (data ?? []).map((t) => ({
            id: t.id,
            name: t.name,
            presetCode: t.preset_code,
            widthMm: Number(t.width_mm),
            heightMm: Number(t.height_mm),
            columns: t.columns,
            columnGapMm: Number(t.column_gap_mm),
            marginTopMm: Number(t.margin_top_mm),
            marginRightMm: Number(t.margin_right_mm),
            marginBottomMm: Number(t.margin_bottom_mm),
            marginLeftMm: Number(t.margin_left_mm),
            paddingMm: Number(t.padding_mm),
            fontSizePt: Number(t.font_size_pt),
            textPosition: t.text_position,
            textAlign: t.text_align,
            showName: t.show_name,
            showSku: t.show_sku,
            showPrice: t.show_price,
            isDefault: t.is_default,
            isActive: t.is_active
          }))
        });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/barcode/templates",
    requireAuthAndPermission("products.edit"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(barcodeTemplateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        if (body.isDefault) {
          await adminClient.from("barcode_label_templates").update({ is_default: false }).neq("id", "00000000-0000-0000-0000-000000000000");
        }
        const { data, error } = await adminClient.from("barcode_label_templates").insert({
          name: body.name,
          preset_code: body.presetCode,
          width_mm: body.widthMm,
          height_mm: body.heightMm,
          columns: body.columns,
          column_gap_mm: body.columnGapMm,
          margin_top_mm: body.marginTopMm,
          margin_right_mm: body.marginRightMm,
          margin_bottom_mm: body.marginBottomMm,
          margin_left_mm: body.marginLeftMm,
          padding_mm: body.paddingMm,
          font_size_pt: body.fontSizePt,
          text_position: body.textPosition,
          text_align: body.textAlign,
          show_name: body.showName,
          show_sku: body.showSku,
          show_price: body.showPrice,
          is_default: body.isDefault,
          created_by: auth.userId
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  return router;
}

// src/modules/finance/routes.ts
import { Router as Router4 } from "express";

// src/lib/permissions/cash-session-guard.ts
async function assertOwnedOpenCashSession(params) {
  if (!params.cashSessionId) {
    if (params.requireCashSession) {
      throw new AppError("VALIDATION_FAILED", {
        details: {
          cashSessionId: [
            params.missingSessionMessageEn ?? "An open cash session belonging to your account is required for CASH transactions."
          ]
        },
        messages: {
          en: params.missingSessionMessageEn ?? "An open cash session belonging to your account is required for CASH transactions.",
          km: params.missingSessionMessageKm ?? "\u178F\u1798\u17D2\u179A\u17BC\u179C\u17B1\u17D2\u1799\u1798\u17B6\u1793\u179C\u1782\u17D2\u1782\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u178A\u17C2\u179B\u1780\u17C6\u1796\u17BB\u1784\u1794\u17BE\u1780\u179A\u1794\u179F\u17CB\u1782\u178E\u1793\u17B8\u17A2\u17D2\u1793\u1780\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u17D4"
        }
      });
    }
    return;
  }
  const { data: sessionRow, error } = await params.adminClient.from("cash_sessions").select("id, status, opened_by").eq("id", params.cashSessionId).maybeSingle();
  if (error) {
    throw new AppError("INTERNAL_ERROR", { cause: error });
  }
  if (!sessionRow || sessionRow.status !== "OPEN") {
    throw new AppError("CASH_SESSION_CLOSED");
  }
  if (sessionRow.opened_by !== params.actorUserId) {
    throw new AppError("AUTH_FORBIDDEN", {
      messages: {
        en: "You cannot record transactions against a cash session opened by another user.",
        km: "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u17A2\u17B6\u1785\u1780\u178F\u17CB\u178F\u17D2\u179A\u17B6\u1794\u17D2\u179A\u178F\u17B7\u1794\u178F\u17D2\u178F\u17B7\u1780\u17B6\u179A\u1785\u17BC\u179B\u1780\u17D2\u1793\u17BB\u1784\u179C\u1782\u17D2\u1782\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u178A\u17C2\u179B\u1794\u17BE\u1780\u178A\u17C4\u1799\u17A2\u17D2\u1793\u1780\u1794\u17D2\u179A\u17BE\u1795\u17D2\u179F\u17C1\u1784\u1794\u17B6\u1793\u1791\u17C1\u17D4"
      }
    });
  }
}
function canDisburseSupplierPayment(effectivePermissions) {
  const perms = new Set(effectivePermissions);
  return perms.has("payments.supplier.create") || perms.has("purchases.approve") || perms.has("expenses.approve");
}
var VALID_PAYMENT_SCOPES = [
  "CUSTOMER_RECEIPT",
  "SUPPLIER_PAYABLE",
  "EXPENSE_PAYMENT",
  "SHIPPING_PAYMENT"
];
function getAllowedPaymentScopes(effectivePermissions) {
  const perms = new Set(effectivePermissions);
  const allowed = [];
  if (perms.has("pos.access") || perms.has("reports.view") || perms.has("settings.manage")) {
    allowed.push("CUSTOMER_RECEIPT");
  }
  if (perms.has("purchases.view") || perms.has("purchases.approve") || perms.has("payments.supplier.create") || perms.has("reports.view") || perms.has("settings.manage")) {
    allowed.push("SUPPLIER_PAYABLE", "SHIPPING_PAYMENT");
  }
  if (perms.has("expenses.create") || perms.has("expenses.approve") || perms.has("reports.view") || perms.has("settings.manage")) {
    allowed.push("EXPENSE_PAYMENT");
  }
  return allowed;
}
function assertCanReadPaymentScope(effectivePermissions, requestedScope) {
  const allowed = getAllowedPaymentScopes(effectivePermissions);
  if (allowed.length === 0) {
    throw new AppError("AUTH_FORBIDDEN");
  }
  if (requestedScope && requestedScope.trim().length > 0) {
    const normalized = requestedScope.trim();
    if (!VALID_PAYMENT_SCOPES.includes(normalized)) {
      throw new AppError("VALIDATION_FAILED", {
        details: { scope: ["Invalid payment scope filter."] }
      });
    }
    if (!allowed.includes(normalized)) {
      throw new AppError("AUTH_FORBIDDEN", {
        messages: {
          en: "You do not have permission to view payments for this scope.",
          km: "\u17A2\u17D2\u1793\u1780\u1798\u17B7\u1793\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7\u1798\u17BE\u179B\u1794\u17D2\u179A\u179C\u178F\u17D2\u178F\u17B7\u1791\u17BC\u1791\u17B6\u178F\u17CB\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u1794\u17D2\u179A\u1797\u17C1\u1791\u1793\u17C1\u17C7\u1791\u17C1\u17D4"
        }
      });
    }
    return [normalized];
  }
  return allowed;
}

// src/lib/supabase/query-helpers.ts
var ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;
function extractIsoDate(value) {
  if (!value) return null;
  const trimmed = value.trim();
  const match = trimmed.match(ISO_DATE_PREFIX_RE);
  return match?.[1] ?? null;
}
function normalizeDateRangeFilter(from, to) {
  const fromDate = extractIsoDate(from);
  const toDate = extractIsoDate(to);
  return {
    fromDate,
    toDate,
    fromIsoStart: fromDate ? `${fromDate}T00:00:00.000Z` : null,
    toIsoEnd: toDate ? `${toDate}T23:59:59.999Z` : null
  };
}
async function fetchAllPaginated(fetchPage, options) {
  const pageSize = Math.max(1, Math.min(1e3, options?.pageSize ?? 1e3));
  const maxRows = Math.max(pageSize, options?.maxRows ?? 1e5);
  const rows = [];
  for (let offset = 0; offset < maxRows; offset += pageSize) {
    const to = offset + pageSize - 1;
    const { data, error } = await fetchPage(offset, to);
    if (error) {
      throw new AppError("INTERNAL_ERROR", { cause: error });
    }
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
  }
  return rows;
}
async function fetchInChunks(values, fetchChunk, chunkSize = 200) {
  const uniqueValues = Array.from(new Set(values));
  if (uniqueValues.length === 0) {
    return [];
  }
  const safeChunkSize = Math.max(1, Math.min(500, chunkSize));
  const results = [];
  for (let i = 0; i < uniqueValues.length; i += safeChunkSize) {
    const chunk = uniqueValues.slice(i, i + safeChunkSize);
    const { data, error } = await fetchChunk(chunk);
    if (error) {
      throw new AppError("INTERNAL_ERROR", { cause: error });
    }
    if (data && data.length > 0) {
      results.push(...data);
    }
  }
  return results;
}

// src/lib/utils/currency.ts
function toUnits4(amount) {
  if (!Number.isFinite(amount)) return 0;
  return Math.round(Number(amount.toFixed(8)) * 1e4);
}
function fromUnits4(units) {
  if (!Number.isFinite(units) || units === 0) return 0;
  return units / 1e4;
}
function round4(amount) {
  return fromUnits4(toUnits4(amount));
}
function roundUsd(amount) {
  if (!Number.isFinite(amount)) return 0;
  const cents = Math.round(Number(amount.toFixed(8)) * 100);
  return cents === 0 ? 0 : cents / 100;
}
function roundKhr(amount) {
  if (!Number.isFinite(amount)) return 0;
  const riels = Math.round(amount);
  return riels === 0 ? 0 : riels;
}

// src/lib/utils/finance.ts
function convertTenderToUsd(input, fxRateUsdToKhr) {
  const fx = fxRateUsdToKhr > 0 ? fxRateUsdToKhr : 4100;
  if (!Number.isFinite(input.amountOriginal) || input.amountOriginal <= 0) {
    throw new RangeError("Tender amount must be strictly positive.");
  }
  const amountOriginal = input.currencyCode === "KHR" ? roundKhr(input.amountOriginal) : round4(input.amountOriginal);
  const amountUsd = input.currencyCode === "KHR" ? round4(amountOriginal / fx) : round4(amountOriginal);
  return {
    currencyCode: input.currencyCode,
    amountOriginal,
    amountUsd,
    fxRateSnapshot: fx
  };
}
function validatePaymentBalance(params) {
  const totalTenderUnits = params.tendersUsd.reduce((sum, v) => sum + toUnits4(v), 0);
  const totalAllocatedUnits = params.allocations.reduce(
    (sum, a) => sum + toUnits4(a.allocatedUsd),
    0
  );
  const totalTenderUsd = fromUnits4(totalTenderUnits);
  const totalAllocatedUsd = fromUnits4(totalAllocatedUnits);
  if (totalTenderUnits <= 0 || totalAllocatedUnits <= 0) {
    return {
      ok: false,
      reason: "EMPTY",
      totalTenderUsd,
      totalAllocatedUsd
    };
  }
  for (const alloc of params.allocations) {
    const allocUnits = toUnits4(alloc.allocatedUsd);
    const remUnits = toUnits4(alloc.remainingBalanceUsd);
    if (allocUnits <= 0 || allocUnits > remUnits + 50) {
      return {
        ok: false,
        reason: "OVERPAYMENT",
        totalTenderUsd,
        totalAllocatedUsd
      };
    }
  }
  if (Math.abs(totalTenderUnits - totalAllocatedUnits) > 100) {
    return {
      ok: false,
      reason: "TENDER_MISMATCH",
      totalTenderUsd,
      totalAllocatedUsd
    };
  }
  return {
    ok: true,
    totalTenderUsd,
    totalAllocatedUsd
  };
}
function computeDebtAgingBuckets(items, asOfDate = /* @__PURE__ */ new Date()) {
  const buckets = {
    bucket0To30Usd: 0,
    bucket31To60Usd: 0,
    bucket61To90Usd: 0,
    bucketOver90Usd: 0,
    totalOutstandingUsd: 0
  };
  const asOfMs = asOfDate.getTime();
  const dayMs = 864e5;
  for (const item of items) {
    const amt = Math.max(0, round4(item.outstandingUsd));
    if (amt <= 0) continue;
    const createdMs = new Date(item.createdAt).getTime();
    const ageDays = Number.isFinite(createdMs) ? Math.max(0, Math.floor((asOfMs - createdMs) / dayMs)) : 0;
    if (ageDays <= 30) {
      buckets.bucket0To30Usd = round4(buckets.bucket0To30Usd + amt);
    } else if (ageDays <= 60) {
      buckets.bucket31To60Usd = round4(buckets.bucket31To60Usd + amt);
    } else if (ageDays <= 90) {
      buckets.bucket61To90Usd = round4(buckets.bucket61To90Usd + amt);
    } else {
      buckets.bucketOver90Usd = round4(buckets.bucketOver90Usd + amt);
    }
    buckets.totalOutstandingUsd = round4(buckets.totalOutstandingUsd + amt);
  }
  return buckets;
}
function validateJournalBalance(lines) {
  if (lines.length < 2) {
    return {
      balanced: false,
      totalDebitUsd: 0,
      totalCreditUsd: 0,
      reason: "A journal entry requires at least 2 lines."
    };
  }
  let totalDebitUnits = 0;
  let totalCreditUnits = 0;
  for (const line of lines) {
    const dUnits = toUnits4(line.debitUsd);
    const cUnits = toUnits4(line.creditUsd);
    if (dUnits < 0 || cUnits < 0 || dUnits === 0 && cUnits === 0 || dUnits > 0 && cUnits > 0) {
      return {
        balanced: false,
        totalDebitUsd: fromUnits4(totalDebitUnits),
        totalCreditUsd: fromUnits4(totalCreditUnits),
        reason: "Each line must have either positive debit or positive credit, never both."
      };
    }
    totalDebitUnits += dUnits;
    totalCreditUnits += cUnits;
  }
  const balanced = totalDebitUnits > 0 && Math.abs(totalDebitUnits - totalCreditUnits) <= 1;
  return {
    balanced,
    totalDebitUsd: fromUnits4(totalDebitUnits),
    totalCreditUsd: fromUnits4(totalCreditUnits),
    ...balanced ? {} : { reason: "Total debit must equal total credit." }
  };
}
function computeProfitAndLoss(input) {
  const grossSalesUnits = toUnits4(input.grossSalesUsd);
  const salesReturnsUnits = toUnits4(input.salesReturnsUsd);
  const netRevenueUnits = grossSalesUnits - salesReturnsUnits;
  const historicalCogsUnits = Math.max(
    0,
    toUnits4(input.historicalSalesCogsUsd) - toUnits4(input.salesReturnCostRestoredUsd)
  );
  const soldCogsAdjustmentUnits = toUnits4(input.postReceiptSoldCogsAdjustmentUsd);
  const totalCogsUnits = historicalCogsUnits + soldCogsAdjustmentUnits;
  const grossProfitUnits = netRevenueUnits - totalCogsUnits;
  const netRevenueUsd = fromUnits4(netRevenueUnits);
  const grossProfitUsd = fromUnits4(grossProfitUnits);
  const grossMarginPct = netRevenueUnits > 0 ? roundUsd(grossProfitUnits / netRevenueUnits * 100) : 0;
  const operatingExpensesUnits = toUnits4(input.operatingExpensesUsd);
  const inventoryLossExpenseUnits = toUnits4(input.inventoryLossExpenseUsd);
  const shippingExpenseUnits = toUnits4(input.shippingExpenseUsd);
  const totalExpensesUnits = operatingExpensesUnits + inventoryLossExpenseUnits + shippingExpenseUnits;
  const netProfitUnits = grossProfitUnits - totalExpensesUnits;
  return {
    grossSalesUsd: fromUnits4(grossSalesUnits),
    salesReturnsUsd: fromUnits4(salesReturnsUnits),
    netRevenueUsd,
    historicalCogsUsd: fromUnits4(historicalCogsUnits),
    soldCogsAdjustmentUsd: fromUnits4(soldCogsAdjustmentUnits),
    totalCogsUsd: fromUnits4(totalCogsUnits),
    grossProfitUsd,
    grossMarginPct,
    operatingExpensesUsd: fromUnits4(operatingExpensesUnits),
    inventoryLossExpenseUsd: fromUnits4(inventoryLossExpenseUnits),
    shippingExpenseUsd: fromUnits4(shippingExpenseUnits),
    totalExpensesUsd: fromUnits4(totalExpensesUnits),
    netProfitUsd: fromUnits4(netProfitUnits),
    remainingInventoryAdjustmentUsd: round4(input.postReceiptRemainingInventoryAdjustmentUsd)
  };
}

// src/modules/finance/routes.ts
function assertAnyPermission(req, allowed) {
  const perms = req.auth?.effectivePermissions ?? [];
  if (!allowed.some((p) => perms.includes(p))) {
    throw new AppError("AUTH_FORBIDDEN");
  }
}
async function writeFinanceAudit(params) {
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: params.action,
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.event, actorEmail: params.actorEmail }
  });
}
async function nextSequenceDoc(docType) {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient.rpc("generate_next_document_number", {
    p_document_type: docType,
    p_year: (/* @__PURE__ */ new Date()).getUTCFullYear()
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}
async function nextFinancePaymentDoc(prefix) {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient.rpc("next_finance_doc_number", {
    p_prefix: prefix,
    p_seq_name: "finance_payment_seq",
    p_year: (/* @__PURE__ */ new Date()).getUTCFullYear()
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}
function toIsoDate(value) {
  if (!value) {
    return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  }
  return value.slice(0, 10);
}
function createPhase6FinanceRouter() {
  const router = Router4();
  router.get(
    "/payment-methods",
    requireAuthAndPermission(),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("payment_methods").select("*").order("is_system", { ascending: false }).order("code", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          paymentMethods: (data ?? []).map((row) => ({
            id: row.id,
            code: row.code,
            methodType: row.method_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            ledgerAccountCode: row.ledger_account_code,
            affectsCashSession: row.affects_cash_session,
            supportsUsd: row.supports_usd,
            supportsKhr: row.supports_khr,
            isSystem: row.is_system,
            isActive: row.is_active
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/payment-methods",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(paymentMethodCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: account } = await adminClient.from("ledger_accounts").select("code").eq("code", body.ledgerAccountCode).eq("is_active", true).maybeSingle();
        if (!account) {
          throw new AppError("NOT_FOUND", { message: "Ledger account code not found." });
        }
        const { data, error } = await adminClient.from("payment_methods").insert({
          code: body.code.toUpperCase(),
          method_type: body.methodType,
          name_en: body.nameEn,
          name_km: body.nameKm,
          ledger_account_code: body.ledgerAccountCode,
          affects_cash_session: body.affectsCashSession,
          supports_usd: body.supportsUsd,
          supports_khr: body.supportsKhr,
          is_system: false,
          is_active: body.isActive,
          created_by: req.auth.userId
        }).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "SETTINGS_CHANGE",
          event: "PAYMENT_METHOD_CREATE",
          module: "finance",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, paymentMethod: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/payment-methods/:id",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(paymentMethodUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from("payment_methods").select("*").eq("id", id).maybeSingle();
        if (!existing) throw new AppError("NOT_FOUND");
        const updates = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (body.nameEn !== void 0) updates.name_en = body.nameEn;
        if (body.nameKm !== void 0) updates.name_km = body.nameKm;
        if (body.methodType !== void 0) updates.method_type = body.methodType;
        if (body.ledgerAccountCode !== void 0) updates.ledger_account_code = body.ledgerAccountCode;
        if (body.affectsCashSession !== void 0) updates.affects_cash_session = body.affectsCashSession;
        if (body.supportsUsd !== void 0) updates.supports_usd = body.supportsUsd;
        if (body.supportsKhr !== void 0) updates.supports_khr = body.supportsKhr;
        if (body.isActive !== void 0) updates.is_active = body.isActive;
        const { data, error } = await adminClient.from("payment_methods").update(updates).eq("id", id).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "SETTINGS_CHANGE",
          event: "PAYMENT_METHOD_UPDATE",
          module: "finance",
          recordId: id,
          beforeValue: existing,
          afterValue: data
        });
        res.json({ ok: true, paymentMethod: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/finance/customer-debt",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["pos.access", "reports.view"]);
        const customerIdFilter = typeof req.query.customerId === "string" && req.query.customerId.trim() ? requireUuid(req.query.customerId.trim()) : null;
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: customers, error: custErr }, { data: openSales, error: salesErr }] = await Promise.all([
          adminClient.from("customers").select("id, customer_code, customer_type, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd, is_active").order("outstanding_balance_usd", { ascending: false }),
          adminClient.from("sales").select("id, invoice_number, customer_id, status, currency_code, fx_rate_snapshot, total_usd, paid_usd, outstanding_usd, created_at").in("status", ["PARTIAL_PAID", "UNPAID"]).gt("outstanding_usd", 0).order("created_at", { ascending: true })
        ]);
        if (custErr) throw mapPostgresError(custErr);
        if (salesErr) throw mapPostgresError(salesErr);
        const salesByCustomer = /* @__PURE__ */ new Map();
        for (const s of openSales ?? []) {
          if (!s.customer_id) continue;
          const list = salesByCustomer.get(s.customer_id) ?? [];
          list.push(s);
          salesByCustomer.set(s.customer_id, list);
        }
        const filteredCustomers = (customers ?? []).filter((c) => !customerIdFilter ? true : c.id === customerIdFilter).map((c) => {
          const invoices = salesByCustomer.get(c.id) ?? [];
          const aging = computeDebtAgingBuckets(
            invoices.map((inv) => ({
              outstandingUsd: Number(inv.outstanding_usd ?? 0),
              createdAt: inv.created_at
            }))
          );
          const creditLimitUsd = Number(c.credit_limit_usd ?? 0);
          const outstandingBalanceUsd = Number(c.outstanding_balance_usd ?? 0);
          return {
            id: c.id,
            customerCode: c.customer_code,
            customerType: c.customer_type,
            nameEn: c.name_en,
            nameKm: c.name_km,
            phone: c.phone,
            creditLimitUsd,
            outstandingBalanceUsd,
            availableCreditUsd: round4(Math.max(0, creditLimitUsd - outstandingBalanceUsd)),
            aging,
            openInvoices: invoices.map((inv) => ({
              id: inv.id,
              invoiceNumber: inv.invoice_number,
              status: inv.status,
              currencyCode: inv.currency_code,
              fxRateSnapshot: Number(inv.fx_rate_snapshot ?? 4100),
              totalUsd: Number(inv.total_usd ?? 0),
              paidUsd: Number(inv.paid_usd ?? 0),
              outstandingUsd: Number(inv.outstanding_usd ?? 0),
              createdAt: inv.created_at
            }))
          };
        });
        const overallAging = computeDebtAgingBuckets(
          (openSales ?? []).map((inv) => ({
            outstandingUsd: Number(inv.outstanding_usd ?? 0),
            createdAt: inv.created_at
          }))
        );
        res.json({
          ok: true,
          overallAging,
          customers: filteredCustomers
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/finance/supplier-payables",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["purchases.view", "reports.view"]);
        const supplierIdFilter = typeof req.query.supplierId === "string" && req.query.supplierId.trim() ? requireUuid(req.query.supplierId.trim()) : null;
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: suppliers, error: supErr },
          { data: pos, error: poErr },
          { data: receipts, error: recErr },
          { data: receiptItems, error: riErr },
          { data: costAdjs, error: caErr },
          { data: purchaseReturns, error: prErr },
          { data: allocs, error: alErr }
        ] = await Promise.all([
          adminClient.from("suppliers").select("id, code, name_en, name_km, phone, payment_terms_days, is_active").order("name_en"),
          adminClient.from("purchase_orders").select("id, po_number, supplier_id, currency_code, fx_rate_snapshot"),
          adminClient.from("purchase_receipts").select("id, receipt_number, purchase_order_id, status, fx_rate_snapshot, confirmed_at, created_at").eq("status", "CONFIRMED"),
          adminClient.from("purchase_receipt_items").select("id, receipt_id, received_qty_pcs, received_unit_cost_usd"),
          adminClient.from("post_receipt_cost_adjustments").select("receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd, status").eq("status", "APPROVED"),
          adminClient.from("purchase_returns").select("receipt_id, total_payable_reduction_usd"),
          adminClient.from("payment_allocations").select("purchase_receipt_id, allocated_usd, is_reversed").not("purchase_receipt_id", "is", null).eq("is_reversed", false)
        ]);
        if (supErr) throw mapPostgresError(supErr);
        if (poErr) throw mapPostgresError(poErr);
        if (recErr) throw mapPostgresError(recErr);
        if (riErr) throw mapPostgresError(riErr);
        if (caErr) throw mapPostgresError(caErr);
        if (prErr) throw mapPostgresError(prErr);
        if (alErr) throw mapPostgresError(alErr);
        const poById = new Map((pos ?? []).map((p) => [p.id, p]));
        const itemReceiptMap = /* @__PURE__ */ new Map();
        const baseByReceipt = /* @__PURE__ */ new Map();
        for (const item of receiptItems ?? []) {
          itemReceiptMap.set(item.id, item.receipt_id);
          const cur = baseByReceipt.get(item.receipt_id) ?? 0;
          baseByReceipt.set(
            item.receipt_id,
            round4(cur + Number(item.received_qty_pcs) * Number(item.received_unit_cost_usd))
          );
        }
        const adjByReceipt = /* @__PURE__ */ new Map();
        for (const adj of costAdjs ?? []) {
          const rId = itemReceiptMap.get(adj.receipt_item_id);
          if (!rId) continue;
          const delta = Number(adj.received_qty_pcs) * (Number(adj.new_unit_cost_usd) - Number(adj.old_unit_cost_usd));
          adjByReceipt.set(rId, round4((adjByReceipt.get(rId) ?? 0) + delta));
        }
        const retByReceipt = /* @__PURE__ */ new Map();
        for (const pr of purchaseReturns ?? []) {
          retByReceipt.set(
            pr.receipt_id,
            round4((retByReceipt.get(pr.receipt_id) ?? 0) + Number(pr.total_payable_reduction_usd ?? 0))
          );
        }
        const paidByReceipt = /* @__PURE__ */ new Map();
        for (const al of allocs ?? []) {
          if (!al.purchase_receipt_id) continue;
          paidByReceipt.set(
            al.purchase_receipt_id,
            round4((paidByReceipt.get(al.purchase_receipt_id) ?? 0) + Number(al.allocated_usd ?? 0))
          );
        }
        const receiptsBySupplier = /* @__PURE__ */ new Map();
        for (const rec of receipts ?? []) {
          const po = poById.get(rec.purchase_order_id);
          if (!po) continue;
          const baseUsd = baseByReceipt.get(rec.id) ?? 0;
          const adjUsd = adjByReceipt.get(rec.id) ?? 0;
          const retUsd = retByReceipt.get(rec.id) ?? 0;
          const paidUsd = paidByReceipt.get(rec.id) ?? 0;
          const totalPayableUsd = round4(Math.max(0, baseUsd + adjUsd - retUsd));
          const outstandingUsd = round4(Math.max(0, totalPayableUsd - paidUsd));
          const list = receiptsBySupplier.get(po.supplier_id) ?? [];
          list.push({
            id: rec.id,
            receiptNumber: rec.receipt_number,
            poNumber: po.po_number,
            currencyCode: po.currency_code,
            fxRateSnapshot: Number(rec.fx_rate_snapshot ?? 4100),
            totalPayableUsd,
            paidUsd,
            outstandingUsd,
            confirmedAt: rec.confirmed_at ?? rec.created_at
          });
          receiptsBySupplier.set(po.supplier_id, list);
        }
        const result = (suppliers ?? []).filter((s) => !supplierIdFilter ? true : s.id === supplierIdFilter).map((s) => {
          const supReceipts = receiptsBySupplier.get(s.id) ?? [];
          const totalPayableUsd = round4(
            supReceipts.reduce((sum, r) => sum + Number(r.totalPayableUsd ?? 0), 0)
          );
          const totalPaidUsd = round4(
            supReceipts.reduce((sum, r) => sum + Number(r.paidUsd ?? 0), 0)
          );
          const outstandingBalanceUsd = round4(
            supReceipts.reduce((sum, r) => sum + Number(r.outstandingUsd ?? 0), 0)
          );
          return {
            id: s.id,
            code: s.code,
            nameEn: s.name_en,
            nameKm: s.name_km,
            phone: s.phone,
            paymentTermsDays: s.payment_terms_days,
            totalPayableUsd,
            totalPaidUsd,
            outstandingBalanceUsd,
            openReceipts: supReceipts.filter((r) => Number(r.outstandingUsd ?? 0) > 1e-3)
          };
        });
        res.json({ ok: true, suppliers: result });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/finance/shipping-payables",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["purchases.view", "reports.view"]);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_shipments").select(
          "id, tracking_number, delivery_status, currency_code, fx_rate_snapshot, shop_share_usd, paid_usd, purchase_orders(po_number), shipping_providers(name_en, name_km)"
        ).neq("delivery_status", "CANCELLED").gt("shop_share_usd", 0).order("created_at", { ascending: false });
        if (error) throw mapPostgresError(error);
        const shipments = (data ?? []).map((row) => {
          const shopShareUsd = Number(row.shop_share_usd ?? 0);
          const paidUsd = Number(row.paid_usd ?? 0);
          const outstandingUsd = round4(Math.max(0, shopShareUsd - paidUsd));
          const poRel = row.purchase_orders;
          const provRel = row.shipping_providers;
          const poObj = Array.isArray(poRel) ? poRel[0] : poRel;
          const provObj = Array.isArray(provRel) ? provRel[0] : provRel;
          return {
            id: row.id,
            trackingNumber: row.tracking_number,
            poNumber: poObj?.po_number ?? "\u2014",
            providerNameEn: provObj?.name_en ?? "Carrier",
            providerNameKm: provObj?.name_km ?? "\u1780\u17D2\u179A\u17BB\u1798\u17A0\u17CA\u17BB\u1793\u178A\u17B9\u1780\u1787\u1789\u17D2\u1787\u17BC\u1793",
            deliveryStatus: row.delivery_status,
            currencyCode: row.currency_code,
            shopShareUsd,
            paidUsd,
            outstandingUsd
          };
        }).filter((s) => s.outstandingUsd > 1e-3);
        res.json({ ok: true, shipments });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/payments",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const scope = typeof req.query.scope === "string" ? req.query.scope : "";
        const status = typeof req.query.status === "string" ? req.query.status : "";
        const allowedScopes = assertCanReadPaymentScope(req.auth.effectivePermissions, scope);
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient.from("payments").select(
          "*, customers(customer_code, name_en, name_km), suppliers(code, name_en, name_km), payment_tenders(*, payment_methods(name_en, name_km)), payment_allocations(*, sales(invoice_number), purchase_receipts(receipt_number), expenses(expense_number, title_en, title_km), purchase_shipments(tracking_number))"
        ).order("created_at", { ascending: false }).limit(100);
        if (allowedScopes.length === 1) {
          query = query.eq("payment_scope", allowedScopes[0]);
        } else {
          query = query.in("payment_scope", allowedScopes);
        }
        if (status) query = query.eq("status", status);
        const { data, error } = await query;
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, payments: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/payments",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(unifiedPaymentCreateSchema, req.body);
        if (body.paymentScope === "CUSTOMER_RECEIPT") {
          assertAnyPermission(req, ["pos.access"]);
        } else if (body.paymentScope === "SUPPLIER_PAYABLE" || body.paymentScope === "SHIPPING_PAYMENT") {
          if (!canDisburseSupplierPayment(req.auth.effectivePermissions)) {
            throw new AppError("AUTH_FORBIDDEN", {
              messages: {
                en: "Supplier and shipping disbursements require payments.supplier.create or approval authority.",
                km: "\u1780\u17B6\u179A\u1791\u17BC\u1791\u17B6\u178F\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1791\u17C5\u17A2\u17D2\u1793\u1780\u1795\u17D2\u1782\u178F\u17CB\u1795\u17D2\u1782\u1784\u17CB \u17AC\u178A\u17B9\u1780\u1787\u1789\u17D2\u1787\u17BC\u1793 \u178F\u1798\u17D2\u179A\u17BC\u179C\u17B1\u17D2\u1799\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7 payments.supplier.create \u17AC\u179F\u17B7\u1791\u17D2\u1792\u17B7\u17A2\u1793\u17BB\u1798\u17D0\u178F\u17D4"
              }
            });
          }
        } else {
          assertAnyPermission(req, ["expenses.approve", "expenses.create", "settings.manage"]);
        }
        const direction = body.paymentScope === "CUSTOMER_RECEIPT" ? "INBOUND" : "OUTBOUND";
        const customerId = body.customerId?.trim() ? body.customerId.trim() : null;
        const supplierId = body.supplierId?.trim() ? body.supplierId.trim() : null;
        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        if (body.paymentScope === "CUSTOMER_RECEIPT" && !customerId) {
          throw new AppError("VALIDATION_FAILED", {
            details: { customerId: ["Customer is required for customer debt payment."] }
          });
        }
        if (body.paymentScope === "SUPPLIER_PAYABLE" && !supplierId) {
          throw new AppError("VALIDATION_FAILED", {
            details: { supplierId: ["Supplier is required for supplier payable payment."] }
          });
        }
        for (const alloc of body.allocations) {
          const nonNullCount = (alloc.saleId ? 1 : 0) + (alloc.purchaseReceiptId ? 1 : 0) + (alloc.expenseId ? 1 : 0) + (alloc.shipmentId ? 1 : 0);
          if (nonNullCount !== 1) {
            throw new AppError("VALIDATION_FAILED", {
              message: "Each allocation must target exactly one obligation."
            });
          }
          if (body.paymentScope === "CUSTOMER_RECEIPT" && !alloc.saleId) {
            throw new AppError("VALIDATION_FAILED");
          }
          if (body.paymentScope === "SUPPLIER_PAYABLE" && !alloc.purchaseReceiptId) {
            throw new AppError("VALIDATION_FAILED");
          }
          if (body.paymentScope === "EXPENSE_PAYMENT" && !alloc.expenseId) {
            throw new AppError("VALIDATION_FAILED");
          }
          if (body.paymentScope === "SHIPPING_PAYMENT" && !alloc.shipmentId) {
            throw new AppError("VALIDATION_FAILED");
          }
        }
        const settings = await getActiveStoreSettings();
        const fx = settings.fxRateUsdToKhr;
        const computedTenders = body.tenders.map((t) => {
          const converted = convertTenderToUsd(
            { currencyCode: t.currencyCode, amountOriginal: t.amountOriginal },
            fx
          );
          return {
            paymentMethodId: t.paymentMethodId,
            currencyCode: converted.currencyCode,
            amountOriginal: converted.amountOriginal,
            amountUsd: converted.amountUsd,
            referenceNo: t.referenceNo ?? "",
            notes: t.notes ?? ""
          };
        });
        const preCheck = validatePaymentBalance({
          tendersUsd: computedTenders.map((t) => t.amountUsd),
          allocations: body.allocations.map((a) => ({
            allocatedUsd: a.allocatedUsd,
            remainingBalanceUsd: 1e8
          }))
        });
        if (!preCheck.ok) {
          throw new AppError(
            preCheck.reason === "OVERPAYMENT" ? "OVERPAYMENT_FORBIDDEN" : "VALIDATION_FAILED",
            { message: "Total payment tenders must match total allocated obligation amount." }
          );
        }
        const adminClient = createServerAdminSupabaseClient();
        const methodIds = Array.from(new Set(body.tenders.map((t) => t.paymentMethodId)));
        const { data: methodRows, error: methodErr } = await adminClient.from("payment_methods").select("id, affects_cash_session, is_active").in("id", methodIds);
        if (methodErr) throw mapPostgresError(methodErr);
        const methodMap = new Map((methodRows ?? []).map((m) => [m.id, m]));
        let requiresCashSession = false;
        for (const t of body.tenders) {
          const method = methodMap.get(t.paymentMethodId);
          if (!method || !method.is_active) {
            throw new AppError("VALIDATION_FAILED", {
              details: { tenders: ["Invalid or inactive payment method selected."] }
            });
          }
          if (method.affects_cash_session) {
            requiresCashSession = true;
          }
        }
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId,
          actorUserId: req.auth.userId,
          requireCashSession: requiresCashSession
        });
        const paymentNumber = body.paymentScope === "CUSTOMER_RECEIPT" ? await nextSequenceDoc("CUSTOMER_PAYMENT") : body.paymentScope === "SUPPLIER_PAYABLE" ? await nextSequenceDoc("SUPPLIER_PAYMENT") : await nextFinancePaymentDoc("EPAY");
        const { data: paymentId, error } = await adminClient.rpc("create_unified_payment_atomic", {
          p_payment_number: paymentNumber,
          p_idempotency_key: body.idempotencyKey,
          p_payment_direction: direction,
          p_payment_scope: body.paymentScope,
          p_customer_id: customerId,
          p_supplier_id: supplierId,
          p_cash_session_id: cashSessionId,
          p_payment_date: toIsoDate(body.paymentDate),
          p_currency_code: body.currencyCode,
          p_fx_rate_snapshot: fx,
          p_notes: body.notes ?? "",
          p_tenders: computedTenders,
          p_allocations: body.allocations,
          p_actor_user_id: req.auth.userId
        });
        if (error || !paymentId) {
          throw mapPostgresError(error);
        }
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PAYMENT",
          event: `UNIFIED_PAYMENT_${body.paymentScope}`,
          module: "finance",
          recordId: String(paymentId),
          afterValue: {
            paymentNumber,
            scope: body.paymentScope,
            totalUsd: preCheck.totalTenderUsd,
            allocations: body.allocations.length
          }
        });
        res.status(201).json({ ok: true, paymentId, paymentNumber });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/payments/:id/reverse",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["sales.void", "expenses.approve", "settings.manage"]);
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(paymentReverseSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: revId, error } = await adminClient.rpc("reverse_unified_payment_atomic", {
          p_payment_id: id,
          p_reason: body.reason,
          p_actor_user_id: req.auth.userId
        });
        if (error) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PAYMENT",
          event: "UNIFIED_PAYMENT_REVERSED",
          module: "finance",
          recordId: id,
          afterValue: { reversalJournalId: revId, reason: body.reason }
        });
        res.json({ ok: true, reversedPaymentId: id, reversalJournalId: revId });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/expense-categories",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["expenses.create", "expenses.approve", "reports.view"]);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("expense_categories").select("*").order("code", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          categories: (data ?? []).map((row) => ({
            id: row.id,
            code: row.code,
            nameEn: row.name_en,
            nameKm: row.name_km,
            ledgerAccountCode: row.ledger_account_code,
            description: row.description,
            isActive: row.is_active
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/expense-categories",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["settings.manage", "expenses.approve"]);
        const body = parseWithAppError(expenseCategoryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: acct } = await adminClient.from("ledger_accounts").select("code").eq("code", body.ledgerAccountCode).eq("is_active", true).maybeSingle();
        if (!acct) {
          throw new AppError("NOT_FOUND", { message: "Ledger account code not found." });
        }
        const { data, error } = await adminClient.from("expense_categories").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          ledger_account_code: body.ledgerAccountCode,
          description: body.description || null,
          is_active: body.isActive,
          created_by: req.auth.userId
        }).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "CREATE",
          event: "EXPENSE_CATEGORY_CREATE",
          module: "expenses",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, category: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/expenses",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        assertAnyPermission(req, ["expenses.create", "expenses.approve", "reports.view"]);
        const status = typeof req.query.status === "string" ? req.query.status : "";
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient.from("expenses").select("*, expense_categories(code, name_en, name_km, ledger_account_code)").order("expense_date", { ascending: false }).order("created_at", { ascending: false }).limit(150);
        if (status) query = query.eq("status", status);
        const { data, error } = await query;
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          expenses: (data ?? []).map((row) => {
            const catRel = row.expense_categories;
            return {
              id: row.id,
              expenseNumber: row.expense_number,
              categoryId: row.category_id,
              categoryNameEn: catRel?.name_en ?? "\u2014",
              categoryNameKm: catRel?.name_km ?? "\u2014",
              titleEn: row.title_en,
              titleKm: row.title_km,
              expenseDate: row.expense_date,
              vendorName: row.vendor_name,
              currencyCode: row.currency_code,
              fxRateSnapshot: Number(row.fx_rate_snapshot ?? 4100),
              amountOriginal: Number(row.amount_original ?? 0),
              amountUsd: Number(row.amount_usd ?? 0),
              paidUsd: Number(row.paid_usd ?? 0),
              outstandingUsd: Number(row.outstanding_usd ?? 0),
              status: row.status,
              evidenceUrl: row.evidence_url,
              notes: row.notes,
              requestedBy: row.requested_by,
              approvedBy: row.approved_by,
              approvedAt: row.approved_at,
              rejectionReason: row.rejection_reason,
              createdAt: row.created_at
            };
          })
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/expenses",
    requireAuthAndPermission("expenses.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(expenseCreateSchema, req.body);
        const settings = await getActiveStoreSettings();
        const fx = settings.fxRateUsdToKhr;
        const converted = convertTenderToUsd(
          { currencyCode: body.currencyCode, amountOriginal: body.amountOriginal },
          fx
        );
        const expenseNumber = await nextSequenceDoc("EXPENSE");
        const adminClient = createServerAdminSupabaseClient();
        const { data: cat } = await adminClient.from("expense_categories").select("id, is_active").eq("id", body.categoryId).maybeSingle();
        if (!cat || !cat.is_active) {
          throw new AppError("NOT_FOUND", { message: "Active expense category not found." });
        }
        const { data, error } = await adminClient.from("expenses").insert({
          expense_number: expenseNumber,
          category_id: body.categoryId,
          title_en: body.titleEn,
          title_km: body.titleKm,
          expense_date: toIsoDate(body.expenseDate),
          vendor_name: body.vendorName || null,
          currency_code: converted.currencyCode,
          fx_rate_snapshot: fx,
          amount_original: converted.amountOriginal,
          amount_usd: converted.amountUsd,
          paid_usd: 0,
          outstanding_usd: converted.amountUsd,
          status: body.submitImmediately ? "SUBMITTED" : "DRAFT",
          evidence_url: body.evidenceUrl || null,
          notes: body.notes || null,
          requested_by: req.auth.userId,
          submitted_at: body.submitImmediately ? (/* @__PURE__ */ new Date()).toISOString() : null
        }).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "CREATE",
          event: "EXPENSE_CREATE",
          module: "expenses",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, expense: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/expenses/:id/submit",
    requireAuthAndPermission("expenses.create"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: exp } = await adminClient.from("expenses").select("*").eq("id", id).maybeSingle();
        if (!exp) throw new AppError("NOT_FOUND");
        if (exp.status !== "DRAFT") {
          throw new AppError("VALIDATION_FAILED", { message: "Only DRAFT expenses can be submitted." });
        }
        const { data, error } = await adminClient.from("expenses").update({
          status: "SUBMITTED",
          submitted_at: (/* @__PURE__ */ new Date()).toISOString(),
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, expense: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/expenses/:id/approve",
    requireAuthAndPermission("expenses.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: journalId, error } = await adminClient.rpc("approve_expense_atomic", {
          p_expense_id: id,
          p_actor_user_id: req.auth.userId
        });
        if (error) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "EXPENSE_APPROVAL",
          event: "EXPENSE_APPROVED",
          module: "expenses",
          recordId: id,
          afterValue: { journalId, status: "APPROVED" }
        });
        res.json({ ok: true, expenseId: id, journalId });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/expenses/:id/reject",
    requireAuthAndPermission("expenses.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(expenseRejectSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: exp } = await adminClient.from("expenses").select("*").eq("id", id).maybeSingle();
        if (!exp) throw new AppError("NOT_FOUND");
        if (exp.requested_by === req.auth.userId) {
          throw new AppError("SELF_APPROVAL_FORBIDDEN");
        }
        if (exp.status !== "DRAFT" && exp.status !== "SUBMITTED") {
          throw new AppError("VALIDATION_FAILED", { message: "Only pending expenses can be rejected." });
        }
        const { data, error } = await adminClient.from("expenses").update({
          status: "REJECTED",
          rejected_by: req.auth.userId,
          rejected_at: (/* @__PURE__ */ new Date()).toISOString(),
          rejection_reason: body.reason,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "EXPENSE_APPROVAL",
          event: "EXPENSE_REJECTED",
          module: "expenses",
          recordId: id,
          afterValue: { status: "REJECTED", reason: body.reason }
        });
        res.json({ ok: true, expense: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/ledger/accounts",
    requireAuthAndPermission("reports.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: accounts, error: accErr }, { data: lines, error: lineErr }] = await Promise.all([
          adminClient.from("ledger_accounts").select("*").order("code", { ascending: true }),
          adminClient.from("journal_lines").select("account_code, debit_usd, credit_usd")
        ]);
        if (accErr) throw mapPostgresError(accErr);
        if (lineErr) throw mapPostgresError(lineErr);
        const totals = /* @__PURE__ */ new Map();
        for (const l of lines ?? []) {
          const cur = totals.get(l.account_code) ?? { debit: 0, credit: 0 };
          totals.set(l.account_code, {
            debit: round4(cur.debit + Number(l.debit_usd ?? 0)),
            credit: round4(cur.credit + Number(l.credit_usd ?? 0))
          });
        }
        res.json({
          ok: true,
          accounts: (accounts ?? []).map((a) => {
            const t = totals.get(a.code) ?? { debit: 0, credit: 0 };
            const balanceUsd = a.normal_balance === "DEBIT" ? round4(t.debit - t.credit) : round4(t.credit - t.debit);
            return {
              id: a.id,
              code: a.code,
              nameEn: a.name_en,
              nameKm: a.name_km,
              accountType: a.account_type,
              normalBalance: a.normal_balance,
              description: a.description,
              isSystem: a.is_system,
              isActive: a.is_active,
              totalDebitUsd: t.debit,
              totalCreditUsd: t.credit,
              balanceUsd
            };
          })
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/ledger/accounts",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(ledgerAccountCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("ledger_accounts").insert({
          code: body.code.trim(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          account_type: body.accountType,
          normal_balance: body.normalBalance,
          description: body.description || null,
          is_system: false,
          is_active: true
        }).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "CREATE",
          event: "LEDGER_ACCOUNT_CREATE",
          module: "ledger",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, account: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/ledger/periods",
    requireAuthAndPermission("reports.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("financial_periods").select("*").order("period_year", { ascending: false }).order("period_month", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          periods: (data ?? []).map((p) => ({
            id: p.id,
            periodCode: p.period_code,
            periodYear: p.period_year,
            periodMonth: p.period_month,
            startDate: p.start_date,
            endDate: p.end_date,
            status: p.status,
            closedBy: p.closed_by,
            closedAt: p.closed_at,
            notes: p.notes
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/ledger/periods/:id",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(financialPeriodStatusSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from("financial_periods").select("*").eq("id", id).maybeSingle();
        if (!existing) throw new AppError("NOT_FOUND");
        const { data, error } = await adminClient.from("financial_periods").update({
          status: body.status,
          closed_by: body.status === "CLOSED" ? req.auth.userId : null,
          closed_at: body.status === "CLOSED" ? (/* @__PURE__ */ new Date()).toISOString() : null,
          notes: body.notes || existing.notes,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).select("*").single();
        if (error || !data) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "SETTINGS_CHANGE",
          event: `FINANCIAL_PERIOD_${body.status}`,
          module: "ledger",
          recordId: id,
          beforeValue: { status: existing.status },
          afterValue: { status: data.status }
        });
        res.json({ ok: true, period: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/ledger/entries",
    requireAuthAndPermission("reports.view"),
    async (req, res, next) => {
      try {
        const sourceType = typeof req.query.sourceType === "string" ? req.query.sourceType : "";
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient.from("journal_entries").select("*, journal_lines(*, ledger_accounts(name_en, name_km))").order("entry_date", { ascending: false }).order("created_at", { ascending: false }).limit(100);
        if (sourceType) {
          query = query.eq("source_type", sourceType);
        }
        const { data, error } = await query;
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, entries: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/ledger/entries",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(manualJournalCreateSchema, req.body);
        const check = validateJournalBalance(
          body.lines.map((l) => ({
            accountCode: l.accountCode,
            debitUsd: l.debitUsd,
            creditUsd: l.creditUsd
          }))
        );
        if (!check.balanced) {
          throw new AppError("UNBALANCED_JOURNAL_ENTRY", {
            message: check.reason ?? "Total debit must equal total credit."
          });
        }
        const settings = await getActiveStoreSettings();
        const dedupeKey = `MANUAL:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`;
        const adminClient = createServerAdminSupabaseClient();
        const { data: entryId, error } = await adminClient.rpc("post_balanced_journal_entry", {
          p_source_type: "MANUAL_ADJUSTMENT",
          p_dedupe_key: dedupeKey,
          p_entry_date: toIsoDate(body.entryDate),
          p_reference_number: body.referenceNumber || "",
          p_description: body.description,
          p_original_currency: body.originalCurrency,
          p_fx_rate_snapshot: settings.fxRateUsdToKhr,
          p_lines: body.lines.map((l) => ({
            accountCode: l.accountCode,
            debitUsd: l.debitUsd,
            creditUsd: l.creditUsd,
            originalCurrency: body.originalCurrency,
            originalAmount: Math.max(l.debitUsd, l.creditUsd),
            memo: l.memo ?? ""
          })),
          p_actor_user_id: req.auth.userId,
          p_refs: {}
        });
        if (error || !entryId) throw mapPostgresError(error);
        await writeFinanceAudit({
          actorUserId: req.auth.userId,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "CREATE",
          event: "MANUAL_JOURNAL_ENTRY",
          module: "ledger",
          recordId: String(entryId),
          afterValue: { totalDebitUsd: check.totalDebitUsd, description: body.description }
        });
        res.status(201).json({ ok: true, entryId });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/ledger/sync-postings",
    requireAuthAndPermission("reports.view"),
    async (req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: existingKeys },
          { data: sales },
          { data: saleItems },
          { data: salePayments },
          { data: salesReturns },
          { data: salesReturnItems },
          { data: voidReqs },
          { data: receipts },
          { data: receiptItems },
          { data: purchaseReturns },
          { data: purchaseReturnItems },
          { data: shipments },
          { data: addCharges },
          { data: costAdjs },
          { data: stockAdjs },
          { data: stockAdjItems },
          { data: damagedLost },
          { data: lostRecoveries }
        ] = await Promise.all([
          adminClient.from("journal_entries").select("dedupe_key"),
          adminClient.from("sales").select("id, invoice_number, status, currency_code, fx_rate_snapshot, total_usd, created_at"),
          adminClient.from("sale_items").select("sale_id, quantity_pcs, cost_wac_usd_snapshot, returned_qty_pcs"),
          adminClient.from("sale_payments").select("sale_id, payment_method, amount_usd, currency_code, amount_original"),
          adminClient.from("sales_returns").select("id, return_number, sale_id, fx_rate_snapshot, total_refund_usd, total_debt_reduction_usd, created_at"),
          adminClient.from("sales_return_items").select("sales_return_id, stock_condition, quantity_pcs, original_cost_wac_usd_snapshot"),
          adminClient.from("sale_void_requests").select("id, void_number, sale_id, status, approved_at, created_at").eq("status", "APPROVED"),
          adminClient.from("purchase_receipts").select("id, receipt_number, status, fx_rate_snapshot, confirmed_at, created_at").eq("status", "CONFIRMED"),
          adminClient.from("purchase_receipt_items").select("receipt_id, received_qty_pcs, received_unit_cost_usd, allocated_shipping_usd, allocated_additional_usd"),
          adminClient.from("purchase_returns").select("id, return_number, fx_rate_snapshot, total_refund_usd, total_payable_reduction_usd, created_at"),
          adminClient.from("purchase_return_items").select("purchase_return_id, quantity_pcs, original_unit_cost_usd"),
          adminClient.from("purchase_shipments").select("id, tracking_number, delivery_status, currency_code, fx_rate_snapshot, shop_share_usd, allocated_to_receipts_usd, created_at").neq("delivery_status", "CANCELLED"),
          adminClient.from("purchase_additional_charges").select("id, charge_type, description, currency_code, fx_rate_snapshot, amount_original, amount_usd, include_in_inventory_cost, created_at"),
          adminClient.from("post_receipt_cost_adjustments").select("id, adjustment_number, status, remaining_inventory_impact_usd, sold_cogs_impact_usd, approved_at, created_at").eq("status", "APPROVED"),
          adminClient.from("stock_adjustments").select("id, adjustment_number, adjustment_kind, status, fx_rate_snapshot, posted_at, created_at").in("status", ["APPROVED", "AUTO_APPROVED"]),
          adminClient.from("stock_adjustment_items").select("adjustment_id, quantity_delta_pcs, unit_cost_usd_snapshot, line_total_usd, financial_treatment"),
          adminClient.from("damaged_lost_records").select("id, record_number, record_type, quantity_pcs, unit_cost_usd_snapshot, fx_rate_snapshot, created_at"),
          adminClient.from("lost_stock_recoveries").select("id, damaged_lost_id, quantity_pcs, restored_cost_usd_snapshot, status, approved_at, created_at").eq("status", "APPROVED")
        ]);
        const postedSet = new Set((existingKeys ?? []).map((k) => k.dedupe_key));
        let createdCount = 0;
        const postIfMissing = async (payload) => {
          if (postedSet.has(payload.dedupeKey)) return;
          const cleanLines = payload.lines.map((l) => ({
            accountCode: l.accountCode,
            debitUsd: round4(l.debitUsd),
            creditUsd: round4(l.creditUsd),
            originalCurrency: l.originalCurrency ?? payload.originalCurrency,
            originalAmount: round4(l.originalAmount ?? Math.max(l.debitUsd, l.creditUsd)),
            memo: l.memo ?? ""
          })).filter((l) => l.debitUsd > 0 || l.creditUsd > 0);
          const check = validateJournalBalance(cleanLines);
          if (!check.balanced) return;
          const { error } = await adminClient.rpc("post_balanced_journal_entry", {
            p_source_type: payload.sourceType,
            p_dedupe_key: payload.dedupeKey,
            p_entry_date: payload.entryDate,
            p_reference_number: payload.referenceNumber,
            p_description: payload.description,
            p_original_currency: payload.originalCurrency,
            p_fx_rate_snapshot: payload.fxRateSnapshot > 0 ? payload.fxRateSnapshot : 4100,
            p_lines: cleanLines,
            p_actor_user_id: req.auth.userId,
            p_refs: payload.refs ?? {}
          });
          if (!error) {
            postedSet.add(payload.dedupeKey);
            createdCount += 1;
          }
        };
        const itemsBySale = /* @__PURE__ */ new Map();
        for (const it of saleItems ?? []) {
          const list = itemsBySale.get(it.sale_id) ?? [];
          list.push(it);
          itemsBySale.set(it.sale_id, list);
        }
        const payBySale = /* @__PURE__ */ new Map();
        for (const sp of salePayments ?? []) {
          const list = payBySale.get(sp.sale_id) ?? [];
          list.push(sp);
          payBySale.set(sp.sale_id, list);
        }
        const saleById = new Map((sales ?? []).map((s) => [s.id, s]));
        for (const sale of sales ?? []) {
          const lines = [];
          const totalUsd = Number(sale.total_usd ?? 0);
          const initialPays = payBySale.get(sale.id) ?? [];
          let initialPaidSum = 0;
          for (const sp of initialPays) {
            const amt = round4(Number(sp.amount_usd ?? 0));
            if (amt <= 0) continue;
            initialPaidSum = round4(initialPaidSum + amt);
            lines.push({
              accountCode: sp.payment_method === "CASH" ? "1010" : "1020",
              debitUsd: amt,
              creditUsd: 0,
              memo: `Checkout ${sp.payment_method}`
            });
          }
          const arPortion = round4(Math.max(0, totalUsd - initialPaidSum));
          if (arPortion > 1e-3) {
            lines.push({
              accountCode: "1100",
              debitUsd: arPortion,
              creditUsd: 0,
              memo: `Customer credit on ${sale.invoice_number}`
            });
          }
          if (totalUsd > 0) {
            lines.push({
              accountCode: "4010",
              debitUsd: 0,
              creditUsd: round4(initialPaidSum + arPortion),
              memo: `Sales revenue ${sale.invoice_number}`
            });
          }
          const cogsTotal = round4(
            (itemsBySale.get(sale.id) ?? []).reduce(
              (sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0),
              0
            )
          );
          if (cogsTotal > 0) {
            lines.push(
              { accountCode: "5010", debitUsd: cogsTotal, creditUsd: 0, memo: `COGS ${sale.invoice_number}` },
              { accountCode: "1200", debitUsd: 0, creditUsd: cogsTotal, memo: `Inventory out ${sale.invoice_number}` }
            );
          }
          await postIfMissing({
            sourceType: "SALE",
            dedupeKey: `SALE:${sale.id}`,
            entryDate: toIsoDate(sale.created_at),
            referenceNumber: sale.invoice_number,
            description: `POS Sale ${sale.invoice_number}`,
            originalCurrency: sale.currency_code ?? "USD",
            fxRateSnapshot: Number(sale.fx_rate_snapshot ?? 4100),
            lines,
            refs: { saleId: sale.id }
          });
        }
        const sriByReturn = /* @__PURE__ */ new Map();
        for (const sri of salesReturnItems ?? []) {
          const list = sriByReturn.get(sri.sales_return_id) ?? [];
          list.push(sri);
          sriByReturn.set(sri.sales_return_id, list);
        }
        for (const sr of salesReturns ?? []) {
          const lines = [];
          const refundUsd = round4(Number(sr.total_refund_usd ?? 0));
          const debtRedUsd = round4(Number(sr.total_debt_reduction_usd ?? 0));
          const totalRevReduction = round4(refundUsd + debtRedUsd);
          if (totalRevReduction > 0) {
            lines.push({ accountCode: "4020", debitUsd: totalRevReduction, creditUsd: 0, memo: sr.return_number });
            if (refundUsd > 0) {
              lines.push({ accountCode: "1010", debitUsd: 0, creditUsd: refundUsd, memo: "Cash refund" });
            }
            if (debtRedUsd > 0) {
              lines.push({ accountCode: "1100", debitUsd: 0, creditUsd: debtRedUsd, memo: "AR reduction" });
            }
          }
          for (const it of sriByReturn.get(sr.id) ?? []) {
            const costUsd = round4(Number(it.quantity_pcs) * Number(it.original_cost_wac_usd_snapshot ?? 0));
            if (costUsd <= 0) continue;
            lines.push(
              {
                accountCode: it.stock_condition === "DAMAGED" ? "6020" : "1200",
                debitUsd: costUsd,
                creditUsd: 0,
                memo: `Return condition ${it.stock_condition}`
              },
              { accountCode: "5010", debitUsd: 0, creditUsd: costUsd, memo: "COGS reversal on return" }
            );
          }
          await postIfMissing({
            sourceType: "SALES_RETURN",
            dedupeKey: `SALES_RETURN:${sr.id}`,
            entryDate: toIsoDate(sr.created_at),
            referenceNumber: sr.return_number,
            description: `Sales Return ${sr.return_number}`,
            originalCurrency: "USD",
            fxRateSnapshot: Number(sr.fx_rate_snapshot ?? 4100),
            lines,
            refs: { salesReturnId: sr.id }
          });
        }
        for (const vr of voidReqs ?? []) {
          const sale = saleById.get(vr.sale_id);
          if (!sale) continue;
          const totalUsd = round4(Number(sale.total_usd ?? 0));
          const paidUsd = round4((payBySale.get(sale.id) ?? []).reduce((s, p) => s + Number(p.amount_usd ?? 0), 0));
          const arUsd = round4(Math.max(0, totalUsd - paidUsd));
          const unreturnedCost = round4(
            (itemsBySale.get(sale.id) ?? []).reduce(
              (sum, it) => sum + Math.max(0, Number(it.quantity_pcs) - Number(it.returned_qty_pcs ?? 0)) * Number(it.cost_wac_usd_snapshot ?? 0),
              0
            )
          );
          const lines = [];
          if (totalUsd > 0) {
            lines.push({ accountCode: "4010", debitUsd: totalUsd, creditUsd: 0, memo: `Void ${sale.invoice_number}` });
            if (paidUsd > 0) {
              lines.push({ accountCode: "1010", debitUsd: 0, creditUsd: Math.min(paidUsd, totalUsd), memo: "Void refund" });
            }
            if (arUsd > 0) {
              lines.push({ accountCode: "1100", debitUsd: 0, creditUsd: arUsd, memo: "Void AR reversal" });
            }
          }
          if (unreturnedCost > 0) {
            lines.push(
              { accountCode: "1200", debitUsd: unreturnedCost, creditUsd: 0, memo: "Inventory restored" },
              { accountCode: "5010", debitUsd: 0, creditUsd: unreturnedCost, memo: "COGS reversed" }
            );
          }
          await postIfMissing({
            sourceType: "SALE_VOID",
            dedupeKey: `SALE_VOID:${vr.id}`,
            entryDate: toIsoDate(vr.approved_at ?? vr.created_at),
            referenceNumber: vr.void_number,
            description: `Void Approval ${vr.void_number} (${sale.invoice_number})`,
            originalCurrency: sale.currency_code ?? "USD",
            fxRateSnapshot: Number(sale.fx_rate_snapshot ?? 4100),
            lines,
            refs: { saleVoidRequestId: vr.id, saleId: sale.id }
          });
        }
        const recItemsByRec = /* @__PURE__ */ new Map();
        for (const ri of receiptItems ?? []) {
          const list = recItemsByRec.get(ri.receipt_id) ?? [];
          list.push(ri);
          recItemsByRec.set(ri.receipt_id, list);
        }
        for (const rec of receipts ?? []) {
          const items = recItemsByRec.get(rec.id) ?? [];
          const baseTotal = round4(
            items.reduce((s, it) => s + Number(it.received_qty_pcs) * Number(it.received_unit_cost_usd), 0)
          );
          const shipTotal = round4(items.reduce((s, it) => s + Number(it.allocated_shipping_usd ?? 0), 0));
          const addTotal = round4(items.reduce((s, it) => s + Number(it.allocated_additional_usd ?? 0), 0));
          const invTotal = round4(baseTotal + shipTotal + addTotal);
          if (invTotal <= 0) continue;
          const lines = [
            { accountCode: "1200", debitUsd: invTotal, creditUsd: 0, memo: `Inventory received ${rec.receipt_number}` }
          ];
          if (baseTotal > 0) {
            lines.push({ accountCode: "2010", debitUsd: 0, creditUsd: baseTotal, memo: `Supplier payable ${rec.receipt_number}` });
          }
          if (shipTotal > 0) {
            lines.push({ accountCode: "2020", debitUsd: 0, creditUsd: shipTotal, memo: "Allocated shipping" });
          }
          if (addTotal > 0) {
            lines.push({ accountCode: "2040", debitUsd: 0, creditUsd: addTotal, memo: "Allocated extra cost" });
          }
          await postIfMissing({
            sourceType: "PURCHASE_RECEIPT",
            dedupeKey: `PURCHASE_RECEIPT:${rec.id}`,
            entryDate: toIsoDate(rec.confirmed_at ?? rec.created_at),
            referenceNumber: rec.receipt_number,
            description: `Purchase Receipt ${rec.receipt_number}`,
            originalCurrency: "USD",
            fxRateSnapshot: Number(rec.fx_rate_snapshot ?? 4100),
            lines,
            refs: { purchaseReceiptId: rec.id }
          });
        }
        const priByRet = /* @__PURE__ */ new Map();
        for (const pri of purchaseReturnItems ?? []) {
          const list = priByRet.get(pri.purchase_return_id) ?? [];
          list.push(pri);
          priByRet.set(pri.purchase_return_id, list);
        }
        for (const pr of purchaseReturns ?? []) {
          const refundUsd = round4(Number(pr.total_refund_usd ?? 0));
          const payRedUsd = round4(Number(pr.total_payable_reduction_usd ?? 0));
          const invRemoved = round4(
            (priByRet.get(pr.id) ?? []).reduce(
              (s, it) => s + Number(it.quantity_pcs) * Number(it.original_unit_cost_usd ?? 0),
              0
            )
          );
          const totalDebit = round4(refundUsd + payRedUsd);
          if (totalDebit <= 0 && invRemoved <= 0) continue;
          const lines = [];
          if (payRedUsd > 0) lines.push({ accountCode: "2010", debitUsd: payRedUsd, creditUsd: 0, memo: pr.return_number });
          if (refundUsd > 0) lines.push({ accountCode: "1010", debitUsd: refundUsd, creditUsd: 0, memo: "Supplier cash refund" });
          if (invRemoved > 0) lines.push({ accountCode: "1200", debitUsd: 0, creditUsd: invRemoved, memo: "Inventory returned" });
          const diff = round4(totalDebit - invRemoved);
          if (diff > 1e-4) {
            lines.push({ accountCode: "5020", debitUsd: 0, creditUsd: diff, memo: "Purchase return cost variance" });
          } else if (diff < -1e-4) {
            lines.push({ accountCode: "5020", debitUsd: Math.abs(diff), creditUsd: 0, memo: "Purchase return cost variance" });
          }
          await postIfMissing({
            sourceType: "PURCHASE_RETURN",
            dedupeKey: `PURCHASE_RETURN:${pr.id}`,
            entryDate: toIsoDate(pr.created_at),
            referenceNumber: pr.return_number,
            description: `Purchase Return ${pr.return_number}`,
            originalCurrency: "USD",
            fxRateSnapshot: Number(pr.fx_rate_snapshot ?? 4100),
            lines,
            refs: { purchaseReturnId: pr.id }
          });
        }
        for (const shp of shipments ?? []) {
          const unallocated = round4(
            Math.max(0, Number(shp.shop_share_usd ?? 0) - Number(shp.allocated_to_receipts_usd ?? 0))
          );
          if (unallocated <= 1e-3) continue;
          await postIfMissing({
            sourceType: "SHIPPING_COST",
            dedupeKey: `SHIPPING_COST:${shp.id}`,
            entryDate: toIsoDate(shp.created_at),
            referenceNumber: shp.tracking_number ?? shp.id.slice(0, 8),
            description: `Unallocated shipping expense (${shp.tracking_number ?? "Shipment"})`,
            originalCurrency: shp.currency_code ?? "USD",
            fxRateSnapshot: Number(shp.fx_rate_snapshot ?? 4100),
            lines: [
              { accountCode: "6030", debitUsd: unallocated, creditUsd: 0, memo: "Shipping expense" },
              { accountCode: "2020", debitUsd: 0, creditUsd: unallocated, memo: "Shipping payable clearing" }
            ],
            refs: { shipmentId: shp.id }
          });
        }
        for (const chg of addCharges ?? []) {
          if (chg.include_in_inventory_cost) continue;
          const amt = round4(Number(chg.amount_usd ?? 0));
          if (amt <= 0) continue;
          await postIfMissing({
            sourceType: "ADDITIONAL_CHARGE",
            dedupeKey: `ADDITIONAL_CHARGE:${chg.id}`,
            entryDate: toIsoDate(chg.created_at),
            referenceNumber: chg.charge_type,
            description: `Additional purchase expense: ${chg.description}`,
            originalCurrency: chg.currency_code ?? "USD",
            fxRateSnapshot: Number(chg.fx_rate_snapshot ?? 4100),
            lines: [
              { accountCode: "6190", debitUsd: amt, creditUsd: 0, memo: chg.description },
              { accountCode: "2040", debitUsd: 0, creditUsd: amt, memo: "Additional charge payable" }
            ],
            refs: { additionalChargeId: chg.id }
          });
        }
        for (const ca of costAdjs ?? []) {
          const rem = round4(Number(ca.remaining_inventory_impact_usd ?? 0));
          const sold = round4(Number(ca.sold_cogs_impact_usd ?? 0));
          const total = round4(rem + sold);
          if (Math.abs(total) <= 1e-4 && Math.abs(rem) <= 1e-4 && Math.abs(sold) <= 1e-4) continue;
          const lines = [];
          if (rem > 0) lines.push({ accountCode: "1200", debitUsd: rem, creditUsd: 0, memo: "Remaining inventory impact" });
          if (rem < 0) lines.push({ accountCode: "1200", debitUsd: 0, creditUsd: Math.abs(rem), memo: "Remaining inventory reduction" });
          if (sold > 0) lines.push({ accountCode: "5020", debitUsd: sold, creditUsd: 0, memo: "Already-sold COGS impact" });
          if (sold < 0) lines.push({ accountCode: "5020", debitUsd: 0, creditUsd: Math.abs(sold), memo: "Already-sold COGS reduction" });
          if (total > 0) lines.push({ accountCode: "2010", debitUsd: 0, creditUsd: total, memo: "Supplier payable increase" });
          if (total < 0) lines.push({ accountCode: "2010", debitUsd: Math.abs(total), creditUsd: 0, memo: "Supplier payable reduction" });
          await postIfMissing({
            sourceType: "COST_ADJUSTMENT",
            dedupeKey: `COST_ADJUSTMENT:${ca.id}`,
            entryDate: toIsoDate(ca.approved_at ?? ca.created_at),
            referenceNumber: ca.adjustment_number,
            description: `Post-Receipt Cost Adjustment ${ca.adjustment_number}`,
            originalCurrency: "USD",
            fxRateSnapshot: 4100,
            lines,
            refs: { costAdjustmentId: ca.id }
          });
        }
        const saiByAdj = /* @__PURE__ */ new Map();
        for (const sai of stockAdjItems ?? []) {
          const list = saiByAdj.get(sai.adjustment_id) ?? [];
          list.push(sai);
          saiByAdj.set(sai.adjustment_id, list);
        }
        for (const adj of stockAdjs ?? []) {
          const lines = [];
          for (const it of saiByAdj.get(adj.id) ?? []) {
            if (it.financial_treatment === "NO_FINANCIAL_POSTING") continue;
            const val = round4(
              Math.abs(Number(it.line_total_usd ?? Number(it.quantity_delta_pcs) * Number(it.unit_cost_usd_snapshot)))
            );
            if (val <= 0) continue;
            if (adj.adjustment_kind === "OPENING_STOCK" && Number(it.quantity_delta_pcs) > 0) {
              lines.push(
                { accountCode: "1200", debitUsd: val, creditUsd: 0, memo: "Opening stock asset" },
                { accountCode: "3010", debitUsd: 0, creditUsd: val, memo: "Opening equity" }
              );
            } else if (Number(it.quantity_delta_pcs) < 0) {
              lines.push(
                { accountCode: "6010", debitUsd: val, creditUsd: 0, memo: "Stock shortage expense" },
                { accountCode: "1200", debitUsd: 0, creditUsd: val, memo: "Inventory reduction" }
              );
            } else {
              lines.push(
                { accountCode: "1200", debitUsd: val, creditUsd: 0, memo: "Stock surplus" },
                { accountCode: "6010", debitUsd: 0, creditUsd: val, memo: "Surplus offset" }
              );
            }
          }
          await postIfMissing({
            sourceType: "STOCK_ADJUSTMENT",
            dedupeKey: `STOCK_ADJUSTMENT:${adj.id}`,
            entryDate: toIsoDate(adj.posted_at ?? adj.created_at),
            referenceNumber: adj.adjustment_number,
            description: `Stock Adjustment ${adj.adjustment_number} (${adj.adjustment_kind})`,
            originalCurrency: "USD",
            fxRateSnapshot: Number(adj.fx_rate_snapshot ?? 4100),
            lines,
            refs: { stockAdjustmentId: adj.id }
          });
        }
        for (const dl of damagedLost ?? []) {
          const amt = round4(Number(dl.quantity_pcs) * Number(dl.unit_cost_usd_snapshot ?? 0));
          if (amt <= 0) continue;
          const expAcct = dl.record_type === "DAMAGED" ? "6020" : "6010";
          await postIfMissing({
            sourceType: "DAMAGED_LOST",
            dedupeKey: `DAMAGED_LOST:${dl.id}`,
            entryDate: toIsoDate(dl.created_at),
            referenceNumber: dl.record_number,
            description: `${dl.record_type} Stock ${dl.record_number}`,
            originalCurrency: "USD",
            fxRateSnapshot: Number(dl.fx_rate_snapshot ?? 4100),
            lines: [
              { accountCode: expAcct, debitUsd: amt, creditUsd: 0, memo: dl.record_type },
              { accountCode: "1200", debitUsd: 0, creditUsd: amt, memo: "Inventory write-down" }
            ],
            refs: { damagedLostId: dl.id }
          });
        }
        for (const recov of lostRecoveries ?? []) {
          const amt = round4(Number(recov.quantity_pcs) * Number(recov.restored_cost_usd_snapshot ?? 0));
          if (amt <= 0) continue;
          await postIfMissing({
            sourceType: "LOST_RECOVERY",
            dedupeKey: `LOST_RECOVERY:${recov.id}`,
            entryDate: toIsoDate(recov.approved_at ?? recov.created_at),
            referenceNumber: recov.id.slice(0, 8),
            description: "Approved lost stock recovery",
            originalCurrency: "USD",
            fxRateSnapshot: 4100,
            lines: [
              { accountCode: "1200", debitUsd: amt, creditUsd: 0, memo: "Recovered inventory restored" },
              { accountCode: "6010", debitUsd: 0, creditUsd: amt, memo: "Loss expense reversed" }
            ],
            refs: { lostRecoveryId: recov.id }
          });
        }
        res.json({ ok: true, newlyPostedCount: createdCount, totalPostedEntries: postedSet.size });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/finance/profit-loss",
    requireAuthAndPermission("reports.view"),
    async (req, res, next) => {
      try {
        const rawFrom = typeof req.query.from === "string" && req.query.from ? req.query.from : null;
        const rawTo = typeof req.query.to === "string" && req.query.to ? req.query.to : null;
        const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizeDateRangeFilter(rawFrom, rawTo);
        const adminClient = createServerAdminSupabaseClient();
        const [
          activeSales,
          activeReturns,
          activeAdjs,
          approvedExpenses,
          journalLines,
          invBalances
        ] = await Promise.all([
          fetchAllPaginated((from, to) => {
            let q = adminClient.from("sales").select("id, status, total_usd, total_khr, currency_code, created_at").neq("status", "VOIDED").order("created_at", { ascending: true }).order("id", { ascending: true });
            if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
            if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient.from("sales_returns").select("id, total_refund_usd, total_debt_reduction_usd, created_at").order("created_at", { ascending: true }).order("id", { ascending: true });
            if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
            if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient.from("post_receipt_cost_adjustments").select("id, remaining_inventory_impact_usd, sold_cogs_impact_usd, status, approved_at").eq("status", "APPROVED").order("approved_at", { ascending: true }).order("id", { ascending: true });
            if (fromIsoStart) q = q.gte("approved_at", fromIsoStart);
            if (toIsoEnd) q = q.lte("approved_at", toIsoEnd);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient.from("expenses").select("id, amount_usd, status, expense_date").in("status", ["APPROVED", "PARTIAL_PAID", "PAID"]).order("expense_date", { ascending: true }).order("id", { ascending: true });
            if (fromDate) q = q.gte("expense_date", fromDate);
            if (toDate) q = q.lte("expense_date", toDate);
            return q.range(from, to);
          }),
          fetchAllPaginated((from, to) => {
            let q = adminClient.from("journal_lines").select("id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date)").in("account_code", ["6010", "6020", "6030"]).order("id", { ascending: true });
            if (fromDate) q = q.gte("journal_entries.entry_date", fromDate);
            if (toDate) q = q.lte("journal_entries.entry_date", toDate);
            return q.range(from, to);
          }),
          fetchAllPaginated(
            (from, to) => adminClient.from("inventory_balances").select("id, quantity_pcs, wac_usd_snapshot, stock_condition").eq("stock_condition", "AVAILABLE").order("id", { ascending: true }).range(from, to)
          )
        ]);
        const [saleItems, salesReturnItems] = await Promise.all([
          fetchInChunks(
            activeSales.map((s) => s.id),
            (ids) => adminClient.from("sale_items").select("sale_id, quantity_pcs, cost_wac_usd_snapshot").in("sale_id", ids)
          ),
          fetchInChunks(
            activeReturns.map((sr) => sr.id),
            (ids) => adminClient.from("sales_return_items").select("sales_return_id, quantity_pcs, original_cost_wac_usd_snapshot").in("sales_return_id", ids)
          )
        ]);
        const grossSalesUsd = activeSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0);
        const grossSalesKhr = activeSales.filter((s) => s.currency_code === "KHR").reduce((sum, s) => sum + Number(s.total_khr ?? 0), 0);
        const historicalSalesCogsUsd = saleItems.reduce(
          (sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0),
          0
        );
        const salesReturnsUsd = activeReturns.reduce(
          (sum, sr) => sum + Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0),
          0
        );
        const salesReturnCostRestoredUsd = salesReturnItems.reduce(
          (sum, sri) => sum + Number(sri.quantity_pcs) * Number(sri.original_cost_wac_usd_snapshot ?? 0),
          0
        );
        const postReceiptSoldCogsAdjustmentUsd = activeAdjs.reduce(
          (sum, ca) => sum + Number(ca.sold_cogs_impact_usd ?? 0),
          0
        );
        const postReceiptRemainingInventoryAdjustmentUsd = activeAdjs.reduce(
          (sum, ca) => sum + Number(ca.remaining_inventory_impact_usd ?? 0),
          0
        );
        const operatingExpensesUsd = approvedExpenses.reduce(
          (sum, ex) => sum + Number(ex.amount_usd ?? 0),
          0
        );
        let inventoryLossExpenseUsd = 0;
        let shippingExpenseUsd = 0;
        for (const jl of journalLines) {
          const net = Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
          if (jl.account_code === "6010" || jl.account_code === "6020") {
            inventoryLossExpenseUsd += net;
          } else if (jl.account_code === "6030") {
            shippingExpenseUsd += net;
          }
        }
        const pnl = computeProfitAndLoss({
          grossSalesUsd,
          salesReturnsUsd,
          historicalSalesCogsUsd,
          salesReturnCostRestoredUsd,
          postReceiptSoldCogsAdjustmentUsd,
          postReceiptRemainingInventoryAdjustmentUsd,
          operatingExpensesUsd,
          inventoryLossExpenseUsd: Math.max(0, inventoryLossExpenseUsd),
          shippingExpenseUsd: Math.max(0, shippingExpenseUsd)
        });
        const currentInventoryValuationUsd = round4(
          (invBalances ?? []).reduce(
            (sum, b) => sum + Number(b.quantity_pcs ?? 0) * Number(b.wac_usd_snapshot ?? 0),
            0
          )
        );
        res.json({
          ok: true,
          summary: {
            ...pnl,
            grossSalesKhr,
            currentInventoryValuationUsd,
            period: { from: fromDate, to: toDate }
          }
        });
      } catch (err) {
        next(err);
      }
    }
  );
  return router;
}

// src/modules/inventory/routes.ts
import { Router as Router5 } from "express";
function createPhase3InventoryRouter() {
  const router = Router5();
  router.get(
    "/warehouse/locations",
    requireAuthAndPermission("inventory.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: locs, error: locErr }, { data: balances, error: balErr }] = await Promise.all([
          adminClient.from("warehouse_locations").select("*").order("location_code", { ascending: true }),
          adminClient.from("inventory_balances").select(
            "location_id, quantity_pcs, stock_condition, product_variants(weight_kg_override, length_cm_override, width_cm_override, height_cm_override, volume_cm3_override, products(weight_kg, length_cm, width_cm, height_cm, volume_cm3))"
          ).gt("quantity_pcs", 0)
        ]);
        if (locErr) throw mapPostgresError(locErr);
        if (balErr) throw mapPostgresError(balErr);
        const usageByLocation = /* @__PURE__ */ new Map();
        for (const row of balances ?? []) {
          const entry = usageByLocation.get(row.location_id) ?? {
            usedPcs: 0,
            usedVolumeCm3: 0,
            usedWeightKg: 0
          };
          const v = row.product_variants;
          const specs = resolveVariantSpecs(
            {
              weightKg: v?.products?.weight_kg != null ? Number(v.products.weight_kg) : null,
              lengthCm: v?.products?.length_cm != null ? Number(v.products.length_cm) : null,
              widthCm: v?.products?.width_cm != null ? Number(v.products.width_cm) : null,
              heightCm: v?.products?.height_cm != null ? Number(v.products.height_cm) : null,
              volumeCm3: v?.products?.volume_cm3 != null ? Number(v.products.volume_cm3) : null
            },
            {
              weightKgOverride: v?.weight_kg_override != null ? Number(v.weight_kg_override) : null,
              lengthCmOverride: v?.length_cm_override != null ? Number(v.length_cm_override) : null,
              widthCmOverride: v?.width_cm_override != null ? Number(v.width_cm_override) : null,
              heightCmOverride: v?.height_cm_override != null ? Number(v.height_cm_override) : null,
              volumeCm3Override: v?.volume_cm3_override != null ? Number(v.volume_cm3_override) : null
            }
          );
          entry.usedPcs += row.quantity_pcs;
          entry.usedVolumeCm3 += (specs.volumeCm3 ?? 0) * row.quantity_pcs;
          entry.usedWeightKg += (specs.weightKg ?? 0) * row.quantity_pcs;
          usageByLocation.set(row.location_id, entry);
        }
        const locations = (locs ?? []).map((l) => {
          const usage = usageByLocation.get(l.id) ?? {
            usedPcs: 0,
            usedVolumeCm3: 0,
            usedWeightKg: 0
          };
          const maxPcs = l.max_pcs_capacity ?? null;
          const maxVol = l.max_volume_cm3 != null ? Number(l.max_volume_cm3) : null;
          const maxWt = l.max_weight_kg != null ? Number(l.max_weight_kg) : null;
          const util = computeLocationUtilization({
            usedPcs: usage.usedPcs,
            usedVolumeCm3: usage.usedVolumeCm3,
            usedWeightKg: usage.usedWeightKg,
            maxPcsCapacity: maxPcs,
            maxVolumeCm3: maxVol,
            maxWeightKg: maxWt
          });
          return {
            id: l.id,
            warehouseId: l.warehouse_id,
            locationCode: l.location_code,
            rack: l.rack,
            shelf: l.shelf,
            bin: l.bin,
            maxPcsCapacity: maxPcs,
            maxVolumeCm3: maxVol,
            maxWeightKg: maxWt,
            isActive: l.is_active,
            usedPcs: util.usedPcs,
            usedVolumeCm3: util.usedVolumeCm3,
            usedWeightKg: util.usedWeightKg,
            pcsPct: util.pcsPct,
            volumePct: util.volumePct,
            weightPct: util.weightPct,
            capacityStatus: util.status
          };
        });
        res.json({ ok: true, locations });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/warehouse/locations",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(warehouseLocationSchema, req.body);
        const { warehouseId } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("warehouse_locations").insert({
          warehouse_id: warehouseId,
          location_code: body.locationCode.toUpperCase(),
          rack: body.rack.toUpperCase(),
          shelf: body.shelf.toUpperCase(),
          bin: body.bin.toUpperCase(),
          max_pcs_capacity: body.maxPcsCapacity ?? null,
          max_volume_cm3: body.maxVolumeCm3 ?? null,
          max_weight_kg: body.maxWeightKg ?? null,
          is_active: body.isActive
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "warehouse_locations",
          recordId: data.id,
          afterValue: body
        });
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/balances",
    requireAuthAndPermission("inventory.view"),
    async (req, res, next) => {
      try {
        const condition = typeof req.query.condition === "string" && req.query.condition ? req.query.condition : null;
        const locationId = typeof req.query.locationId === "string" && req.query.locationId ? req.query.locationId : null;
        const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
        const alertFilter = typeof req.query.alert === "string" ? req.query.alert : null;
        const adminClient = createServerAdminSupabaseClient();
        let q = adminClient.from("inventory_balances").select(
          "id, variant_id, warehouse_id, location_id, stock_condition, quantity_pcs, wac_usd_snapshot, updated_at, warehouse_locations(location_code), product_variants(sku, min_stock_pcs, product_id, colors(name_en, name_km), sizes(code), products(sku, name_en, name_km, barcode))"
        ).order("updated_at", { ascending: false });
        if (condition) q = q.eq("stock_condition", condition);
        if (locationId) q = q.eq("location_id", locationId);
        const { data, error } = await q;
        if (error) throw mapPostgresError(error);
        const rows = (data ?? []).map((row) => {
          const loc = row.warehouse_locations;
          const v = row.product_variants;
          return {
            id: row.id,
            variantId: row.variant_id,
            variantSku: v?.sku ?? "",
            productId: v?.product_id ?? "",
            productSku: v?.products?.sku ?? "",
            productNameEn: v?.products?.name_en ?? "",
            productNameKm: v?.products?.name_km ?? "",
            colorNameEn: v?.colors?.name_en ?? "",
            colorNameKm: v?.colors?.name_km ?? "",
            sizeCode: v?.sizes?.code ?? "",
            minStockPcs: Number(v?.min_stock_pcs ?? 0),
            warehouseId: row.warehouse_id,
            locationId: row.location_id,
            locationCode: loc?.location_code ?? "",
            stockCondition: row.stock_condition,
            quantityPcs: row.quantity_pcs,
            wacUsdSnapshot: Number(row.wac_usd_snapshot),
            updatedAt: row.updated_at
          };
        }).filter((item) => {
          if (search) {
            const hay = `${item.variantSku} ${item.productSku} ${item.productNameEn} ${item.productNameKm} ${item.locationCode}`.toLowerCase();
            if (!hay.includes(search)) return false;
          }
          if (alertFilter === "OUT") {
            return item.stockCondition === "AVAILABLE" && item.quantityPcs === 0;
          }
          if (alertFilter === "LOW") {
            return item.stockCondition === "AVAILABLE" && item.quantityPcs > 0 && item.quantityPcs <= item.minStockPcs;
          }
          return true;
        });
        res.json({ ok: true, balances: rows });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/movements",
    requireAuthAndPermission("inventory.view"),
    async (req, res, next) => {
      try {
        const query = parseWithAppError(paginationSchema, req.query);
        const variantId = typeof req.query.variantId === "string" && req.query.variantId ? requireUuid(req.query.variantId) : null;
        const adminClient = createServerAdminSupabaseClient();
        const from = (query.page - 1) * query.pageSize;
        const to = from + query.pageSize - 1;
        let q = adminClient.from("stock_movements").select(
          "id, variant_id, stock_condition, movement_type, quantity_delta_pcs, balance_after_pcs, unit_cost_usd_snapshot, fx_rate_snapshot, reference_type, reference_number, notes, created_at, warehouse_locations(location_code), product_variants(sku, products(name_en, name_km)), user_profiles(email)",
          { count: "exact" }
        ).order("created_at", { ascending: false }).range(from, to);
        if (variantId) q = q.eq("variant_id", variantId);
        const { data, count, error } = await q;
        if (error) throw mapPostgresError(error);
        const movements = (data ?? []).map((row) => {
          const loc = row.warehouse_locations;
          const v = row.product_variants;
          const actor = row.user_profiles;
          return {
            id: row.id,
            variantId: row.variant_id,
            variantSku: v?.sku ?? "",
            productNameEn: v?.products?.name_en ?? "",
            productNameKm: v?.products?.name_km ?? "",
            locationCode: loc?.location_code ?? "",
            stockCondition: row.stock_condition,
            movementType: row.movement_type,
            quantityDeltaPcs: row.quantity_delta_pcs,
            balanceAfterPcs: row.balance_after_pcs,
            unitCostUsdSnapshot: Number(row.unit_cost_usd_snapshot),
            fxRateSnapshot: Number(row.fx_rate_snapshot),
            referenceType: row.reference_type,
            referenceNumber: row.reference_number,
            notes: row.notes,
            actorEmail: actor?.email ?? null,
            createdAt: row.created_at
          };
        });
        res.json({ ok: true, movements, total: count ?? 0 });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/variance-reasons",
    requireAuthAndPermission("inventory.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("variance_reasons").select("*").order("category", { ascending: true }).order("name_en", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          reasons: (data ?? []).map((r) => ({
            id: r.id,
            code: r.code,
            nameEn: r.name_en,
            nameKm: r.name_km,
            category: r.category,
            financialTreatment: r.financial_treatment,
            requiresEvidence: r.requires_evidence,
            isActive: r.is_active
          }))
        });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/variance-reasons",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(varianceReasonSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("variance_reasons").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          category: body.category,
          financial_treatment: body.financialTreatment,
          requires_evidence: body.requiresEvidence,
          is_active: body.isActive
        }).select("id").single();
        if (error || !data) throw mapPostgresError(error);
        res.status(201).json({ ok: true, id: data.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/adjustments",
    requireAuthAndPermission("inventory.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("stock_adjustments").select(
          "*, user_profiles!stock_adjustments_requested_by_fkey(email), stock_adjustment_items(id, variant_id, location_id, stock_condition, quantity_delta_pcs, unit_cost_usd_snapshot, line_total_usd, financial_treatment, product_variants(sku), warehouse_locations(location_code))"
        ).order("created_at", { ascending: false }).limit(50);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, adjustments: data ?? [] });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/adjustments",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(stockAdjustmentCreateSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { data: reasonRow, error: reasonErr } = await adminClient.from("variance_reasons").select("*").eq("id", body.reasonId).single();
        if (reasonErr || !reasonRow) {
          throw new AppError("VALIDATION_FAILED", { details: { reasonId: ["Invalid variance reason"] } });
        }
        const variantIds = body.items.map((i) => i.variantId);
        const [{ data: variants }, { data: rules }, { data: adjNumber, error: seqErr }] = await Promise.all([
          adminClient.from("product_variants").select("id, current_wac_usd, products(category_id)").in("id", variantIds),
          adminClient.from("stock_adjustment_rules").select("*").eq("is_active", true),
          adminClient.rpc("generate_next_document_number", {
            p_document_type: "STOCK_ADJUSTMENT"
          })
        ]);
        if (seqErr || !adjNumber) throw mapPostgresError(seqErr);
        const variantMap = new Map(
          (variants ?? []).map((v) => [
            v.id,
            {
              wac: Number(v.current_wac_usd ?? 0),
              categoryId: v.products?.category_id ?? ""
            }
          ])
        );
        let totalShortageUsd = 0;
        let totalSurplusUsd = 0;
        let totalAbsPcs = 0;
        const categoryIds = [];
        const preparedItems = body.items.map((item) => {
          const vMeta = variantMap.get(item.variantId);
          if (!vMeta) {
            throw new AppError("NOT_FOUND");
          }
          if (vMeta.categoryId) categoryIds.push(vMeta.categoryId);
          const costUsd = item.unitCostUsd > 0 ? item.unitCostUsd : vMeta.wac;
          const lineTotal = Number((Math.abs(item.quantityDeltaPcs) * costUsd).toFixed(4));
          totalAbsPcs += Math.abs(item.quantityDeltaPcs);
          if (item.quantityDeltaPcs < 0) totalShortageUsd += lineTotal;
          else totalSurplusUsd += lineTotal;
          return {
            variant_id: item.variantId,
            location_id: item.locationId,
            stock_condition: item.stockCondition,
            quantity_delta_pcs: item.quantityDeltaPcs,
            unit_cost_usd_snapshot: costUsd,
            line_total_usd: lineTotal,
            financial_treatment: reasonRow.financial_treatment,
            reason_id: reasonRow.id,
            reason_snapshot: {
              code: reasonRow.code,
              nameEn: reasonRow.name_en,
              nameKm: reasonRow.name_km,
              financialTreatment: reasonRow.financial_treatment
            }
          };
        });
        const requiresApproval = evaluateAdjustmentRequiresApproval({
          adjustmentKind: body.adjustmentKind,
          totalAbsPcs,
          totalShortageUsd,
          fxRateUsdToKhr,
          requesterRoleKey: auth.profile.roleKey,
          productCategoryIds: categoryIds,
          rules: (rules ?? []).map((r) => ({
            categoryId: r.category_id,
            roleKey: r.role_key,
            autoApproveMaxPcs: r.auto_approve_max_pcs,
            autoApproveMaxShortageUsd: Number(r.auto_approve_max_shortage_usd),
            autoApproveMaxShortageKhr: Number(r.auto_approve_max_shortage_khr)
          }))
        });
        const { data: adj, error: adjErr } = await adminClient.from("stock_adjustments").insert({
          adjustment_number: String(adjNumber),
          adjustment_kind: body.adjustmentKind,
          status: body.autoSubmit ? "PENDING_APPROVAL" : "DRAFT",
          requires_approval: requiresApproval,
          fx_rate_snapshot: fxRateUsdToKhr,
          total_shortage_usd: totalShortageUsd,
          total_surplus_usd: totalSurplusUsd,
          reason_id: reasonRow.id,
          reason_snapshot: {
            code: reasonRow.code,
            nameEn: reasonRow.name_en,
            nameKm: reasonRow.name_km
          },
          notes: body.notes || null,
          requested_by: auth.userId
        }).select("id, adjustment_number").single();
        if (adjErr || !adj) throw mapPostgresError(adjErr);
        const { error: itemsErr } = await adminClient.from("stock_adjustment_items").insert(preparedItems.map((i) => ({ ...i, adjustment_id: adj.id })));
        if (itemsErr) throw mapPostgresError(itemsErr);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "stock_adjustments",
          recordId: adj.id,
          afterValue: {
            adjustmentNumber: adj.adjustment_number,
            kind: body.adjustmentKind,
            itemCount: preparedItems.length
          }
        });
        res.status(201).json({ ok: true, id: adj.id, adjustmentNumber: adj.adjustment_number });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/adjustments/:id/approve",
    requireAuthAndPermission("inventory.approve"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adjId = requireUuid(req.params.id);
        await approveStockAdjustmentById({
          adjustmentId: adjId,
          approverUserId: auth.userId
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/adjustments/:id/reject",
    requireAuthAndPermission("inventory.approve"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adjId = requireUuid(req.params.id);
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
        const adminClient = createServerAdminSupabaseClient();
        const { data: adj } = await adminClient.from("stock_adjustments").select("id, status").eq("id", adjId).single();
        if (!adj) throw new AppError("NOT_FOUND");
        if (adj.status === "APPROVED") throw new AppError("CONFLICT_DUPLICATE");
        const { error } = await adminClient.from("stock_adjustments").update({
          status: "REJECTED",
          rejected_by: auth.userId,
          rejected_at: (/* @__PURE__ */ new Date()).toISOString(),
          rejection_reason: reason || null
        }).eq("id", adjId);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/stock-counts",
    requireAuthAndPermission("inventory.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: sessions, error }, { data: settings }] = await Promise.all([
          adminClient.from("stock_count_sessions").select("*, user_profiles!stock_count_sessions_created_by_fkey(email)").order("created_at", { ascending: false }).limit(40),
          adminClient.from("stock_count_settings").select("*").eq("id", 1).maybeSingle()
        ]);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, sessions: sessions ?? [], settings: settings ?? null });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/stock-counts/:id",
    requireAuthAndPermission("inventory.view"),
    async (req, res, next) => {
      try {
        const sessionId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: session, error: sessErr } = await adminClient.from("stock_count_sessions").select("*").eq("id", sessionId).single();
        if (sessErr || !session) throw new AppError("NOT_FOUND");
        const { data: items, error: itemErr } = await adminClient.from("stock_count_items").select(
          "*, warehouse_locations(location_code), product_variants(sku, colors(name_en, name_km), sizes(code), products(name_en, name_km))"
        ).eq("session_id", sessionId);
        if (itemErr) throw mapPostgresError(itemErr);
        const hideSystemStock = session.is_blind && (session.status === "DRAFT" || session.status === "COUNTING" || session.status === "RECOUNT_REQUIRED");
        const mappedItems = (items ?? []).map((item) => ({
          id: item.id,
          variantId: item.variant_id,
          locationId: item.location_id,
          stockCondition: item.stock_condition,
          variantSku: item.product_variants?.sku ?? "",
          productNameEn: item.product_variants?.products?.name_en ?? "",
          productNameKm: item.product_variants?.products?.name_km ?? "",
          locationCode: item.warehouse_locations?.location_code ?? "",
          snapshotSystemPcs: hideSystemStock ? null : item.snapshot_system_pcs,
          subsequentMovementPcs: hideSystemStock ? null : item.subsequent_movement_pcs,
          reconciledSystemPcs: hideSystemStock ? null : item.reconciled_system_pcs,
          countedPcs: item.counted_pcs,
          recountPcs: item.recount_pcs,
          recountCount: item.recount_count,
          variancePcs: hideSystemStock ? null : item.variance_pcs,
          unitWacUsdSnapshot: Number(item.unit_wac_usd_snapshot),
          varianceReasonId: item.variance_reason_id,
          notes: item.notes
        }));
        res.json({ ok: true, session, items: mappedItems, blindMasked: hideSystemStock });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/stock-counts",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(stockCountCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { warehouseId } = await getActiveStoreSettings();
        const [{ data: settings }, { data: balances, error: balErr }] = await Promise.all([
          adminClient.from("stock_count_settings").select("*").eq("id", 1).maybeSingle(),
          adminClient.from("inventory_balances").select(
            "variant_id, location_id, stock_condition, quantity_pcs, wac_usd_snapshot, product_variants(category_id:products(category_id), current_wac_usd)"
          ).eq("warehouse_id", warehouseId).eq("stock_condition", "AVAILABLE")
        ]);
        if (balErr) throw mapPostgresError(balErr);
        let targetRows = balances ?? [];
        if (body.scopeType === "LOCATION" && body.locationId) {
          targetRows = targetRows.filter((b) => b.location_id === body.locationId);
        } else if (body.scopeType === "VARIANT" && body.variantIds?.length) {
          const allowed = new Set(body.variantIds);
          targetRows = targetRows.filter((b) => allowed.has(b.variant_id));
        } else if (body.scopeType === "CATEGORY" && body.categoryId) {
          targetRows = targetRows.filter((b) => {
            const pv = b.product_variants;
            return pv?.category_id?.category_id === body.categoryId;
          });
        }
        const sessionNumber = `CNT-${(/* @__PURE__ */ new Date()).getFullYear()}-${String(Date.now()).slice(-6)}`;
        const { data: session, error: sessErr } = await adminClient.from("stock_count_sessions").insert({
          session_number: sessionNumber,
          title_en: body.titleEn,
          title_km: body.titleKm,
          scope_type: body.scopeType,
          scope_filter: {
            categoryId: body.categoryId ?? null,
            locationId: body.locationId ?? null,
            variantIds: body.variantIds ?? null
          },
          concurrency_mode: body.concurrencyMode,
          is_blind: body.isBlind,
          status: body.scheduledAt ? "DRAFT" : "COUNTING",
          max_recount_attempts: settings?.max_recount_attempts ?? 2,
          scheduled_at: body.scheduledAt ?? null,
          started_at: body.scheduledAt ? null : (/* @__PURE__ */ new Date()).toISOString(),
          created_by: auth.userId,
          notes: body.notes || null
        }).select("id, session_number").single();
        if (sessErr || !session) throw mapPostgresError(sessErr);
        if (targetRows.length > 0) {
          const countItems = targetRows.map((b) => {
            const pv = b.product_variants;
            return {
              session_id: session.id,
              variant_id: b.variant_id,
              location_id: b.location_id,
              stock_condition: b.stock_condition,
              snapshot_system_pcs: b.quantity_pcs,
              reconciled_system_pcs: b.quantity_pcs,
              unit_wac_usd_snapshot: Number(b.wac_usd_snapshot || pv?.current_wac_usd || 0)
            };
          });
          const { error: itemErr } = await adminClient.from("stock_count_items").insert(countItems);
          if (itemErr) throw mapPostgresError(itemErr);
        }
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "CREATE",
          module: "stock_counts",
          recordId: session.id,
          afterValue: {
            sessionNumber: session.session_number,
            scopeType: body.scopeType,
            concurrencyMode: body.concurrencyMode,
            isBlind: body.isBlind
          }
        });
        res.status(201).json({ ok: true, id: session.id, sessionNumber: session.session_number });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/stock-counts/:id/record",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const sessionId = requireUuid(req.params.id);
        const body = parseWithAppError(stockCountRecordSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: session } = await adminClient.from("stock_count_sessions").select("*").eq("id", sessionId).single();
        if (!session) throw new AppError("NOT_FOUND");
        if (!["DRAFT", "COUNTING", "RECOUNT_REQUIRED"].includes(session.status)) {
          throw new AppError("CONFLICT_DUPLICATE");
        }
        const { data: existingItems } = await adminClient.from("stock_count_items").select("*").eq("session_id", sessionId);
        const itemMap = new Map((existingItems ?? []).map((i) => [i.id, i]));
        for (const entry of body.items) {
          const item = itemMap.get(entry.itemId);
          if (!item) continue;
          if (entry.isRecount && item.recount_count >= session.max_recount_attempts) {
            throw new AppError("VALIDATION_FAILED", {
              details: { recount: ["Maximum recount attempts reached for this session"] }
            });
          }
          const calc = computeStockCountLineVariance({
            snapshotSystemPcs: item.snapshot_system_pcs,
            subsequentMovementPcs: item.subsequent_movement_pcs,
            concurrencyMode: session.concurrency_mode,
            physicalCountedPcs: entry.countedPcs,
            unitWacUsd: Number(item.unit_wac_usd_snapshot)
          });
          const updatePayload = {
            reconciled_system_pcs: calc.reconciledSystemPcs,
            variance_pcs: calc.variancePcs,
            variance_reason_id: entry.varianceReasonId ?? item.variance_reason_id,
            notes: entry.notes || item.notes
          };
          if (entry.isRecount) {
            updatePayload.recount_pcs = entry.countedPcs;
            updatePayload.recount_count = item.recount_count + 1;
          } else {
            updatePayload.counted_pcs = entry.countedPcs;
          }
          await adminClient.from("stock_count_items").update(updatePayload).eq("id", item.id);
        }
        if (session.status === "DRAFT") {
          await adminClient.from("stock_count_sessions").update({ status: "COUNTING", started_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", sessionId);
        }
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/stock-counts/:id/submit",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const sessionId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: session } = await adminClient.from("stock_count_sessions").select("id, status").eq("id", sessionId).single();
        if (!session) throw new AppError("NOT_FOUND");
        const { error } = await adminClient.from("stock_count_sessions").update({ status: "PENDING_APPROVAL", submitted_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", sessionId);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/stock-counts/:id/approve",
    requireAuthAndPermission("inventory.approve"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const sessionId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();
        const { data: session } = await adminClient.from("stock_count_sessions").select("*").eq("id", sessionId).single();
        if (!session) throw new AppError("NOT_FOUND");
        if (session.status === "APPROVED") {
          throw new AppError("CONFLICT_DUPLICATE");
        }
        assertNotSelfApproval(session.created_by, auth.userId);
        const [{ data: items }, { data: defaultReasons }] = await Promise.all([
          adminClient.from("stock_count_items").select("*").eq("session_id", sessionId),
          adminClient.from("variance_reasons").select("*").in("category", ["SHORTAGE", "SURPLUS"])
        ]);
        const shortageReason = (defaultReasons ?? []).find((r) => r.category === "SHORTAGE");
        const surplusReason = (defaultReasons ?? []).find((r) => r.category === "SURPLUS");
        const varianceItems = (items ?? []).filter((item) => {
          const physical = item.verified_pcs ?? item.recount_pcs ?? item.counted_pcs;
          return physical !== null && physical !== void 0 && item.variance_pcs !== 0;
        });
        let createdAdjustmentNumber = null;
        if (varianceItems.length > 0) {
          const { data: adjNum, error: seqErr } = await adminClient.rpc(
            "generate_next_document_number",
            { p_document_type: "STOCK_ADJUSTMENT" }
          );
          if (seqErr || !adjNum) throw mapPostgresError(seqErr);
          createdAdjustmentNumber = String(adjNum);
          let totalShortageUsd = 0;
          let totalSurplusUsd = 0;
          for (const item of varianceItems) {
            const lineUsd = Number(
              (Math.abs(item.variance_pcs) * Number(item.unit_wac_usd_snapshot)).toFixed(4)
            );
            if (item.variance_pcs < 0) totalShortageUsd += lineUsd;
            else totalSurplusUsd += lineUsd;
          }
          const { data: adj, error: adjErr } = await adminClient.from("stock_adjustments").insert({
            adjustment_number: createdAdjustmentNumber,
            adjustment_kind: "STOCK_COUNT_ADJUSTMENT",
            stock_count_session_id: session.id,
            status: "APPROVED",
            requires_approval: true,
            fx_rate_snapshot: fxRateUsdToKhr,
            total_shortage_usd: totalShortageUsd,
            total_surplus_usd: totalSurplusUsd,
            notes: `Posted from Stock Count ${session.session_number}`,
            requested_by: session.created_by,
            approved_by: auth.userId,
            approved_at: (/* @__PURE__ */ new Date()).toISOString(),
            posted_at: (/* @__PURE__ */ new Date()).toISOString()
          }).select("id").single();
          if (adjErr || !adj) throw mapPostgresError(adjErr);
          for (const item of varianceItems) {
            const isShortage = item.variance_pcs < 0;
            const reasonUsed = isShortage ? shortageReason : surplusReason;
            const lineUsd = Number(
              (Math.abs(item.variance_pcs) * Number(item.unit_wac_usd_snapshot)).toFixed(4)
            );
            await adminClient.from("stock_adjustment_items").insert({
              adjustment_id: adj.id,
              variant_id: item.variant_id,
              location_id: item.location_id,
              stock_condition: item.stock_condition,
              quantity_delta_pcs: item.variance_pcs,
              unit_cost_usd_snapshot: item.unit_wac_usd_snapshot,
              line_total_usd: lineUsd,
              financial_treatment: isShortage ? "EXPENSE_LOSS" : "INVENTORY_ADJUSTMENT",
              reason_id: item.variance_reason_id ?? reasonUsed?.id ?? null,
              reason_snapshot: reasonUsed ? { code: reasonUsed.code, nameEn: reasonUsed.name_en, nameKm: reasonUsed.name_km } : null
            });
            const { error: movErr } = await adminClient.rpc("apply_stock_movement", {
              p_variant_id: item.variant_id,
              p_warehouse_id: warehouseId,
              p_location_id: item.location_id,
              p_stock_condition: item.stock_condition,
              p_movement_type: isShortage ? "COUNT_SHORTAGE" : "COUNT_SURPLUS",
              p_quantity_delta_pcs: item.variance_pcs,
              p_unit_cost_usd_snapshot: Number(item.unit_wac_usd_snapshot),
              p_fx_rate_snapshot: fxRateUsdToKhr,
              p_reference_type: "STOCK_COUNT",
              p_reference_id: session.id,
              p_reference_number: createdAdjustmentNumber,
              p_reason_id: item.variance_reason_id ?? reasonUsed?.id ?? null,
              p_reason_snapshot: null,
              p_notes: `Stock Count ${session.session_number}`,
              p_actor_user_id: auth.userId
            });
            if (movErr) throw mapPostgresError(movErr);
          }
        }
        await adminClient.from("stock_count_sessions").update({
          status: "APPROVED",
          approved_by: auth.userId,
          approved_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", session.id);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "STOCK_ADJUSTMENT",
          module: "stock_counts",
          recordId: session.id,
          afterValue: {
            sessionNumber: session.session_number,
            adjustmentNumber: createdAdjustmentNumber,
            varianceLines: varianceItems.length
          }
        });
        res.json({ ok: true, adjustmentNumber: createdAdjustmentNumber });
      } catch (error) {
        next(error);
      }
    }
  );
  router.get(
    "/inventory/damaged-lost",
    requireAuthAndPermission("inventory.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("damaged_lost_records").select(
          "*, product_variants(sku, products(name_en, name_km)), warehouse_locations(location_code), repair_requests(*), lost_stock_recoveries(*)"
        ).order("created_at", { ascending: false }).limit(60);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, records: data ?? [] });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/damaged-lost",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(damagedLostCreateSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();
        const [{ data: variant }, { data: reasonRow }] = await Promise.all([
          adminClient.from("product_variants").select("id, current_wac_usd").eq("id", body.variantId).single(),
          adminClient.from("variance_reasons").select("*").eq("id", body.reasonId).single()
        ]);
        if (!variant || !reasonRow) throw new AppError("NOT_FOUND");
        const recordNumber = `DL-${(/* @__PURE__ */ new Date()).getFullYear()}-${String(Date.now()).slice(-6)}`;
        const costSnapshot = Number(variant.current_wac_usd ?? 0);
        const { error: outErr } = await adminClient.rpc("apply_stock_movement", {
          p_variant_id: body.variantId,
          p_warehouse_id: warehouseId,
          p_location_id: body.locationId,
          p_stock_condition: "AVAILABLE",
          p_movement_type: body.recordType === "DAMAGED" ? "DAMAGE_OUT" : "LOSS_OUT",
          p_quantity_delta_pcs: -body.quantityPcs,
          p_unit_cost_usd_snapshot: costSnapshot,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_reference_type: "DAMAGED_LOST",
          p_reference_id: null,
          p_reference_number: recordNumber,
          p_reason_id: reasonRow.id,
          p_reason_snapshot: {
            code: reasonRow.code,
            nameEn: reasonRow.name_en,
            nameKm: reasonRow.name_km
          },
          p_notes: body.inspectionNotes || null,
          p_actor_user_id: auth.userId
        });
        if (outErr) throw mapPostgresError(outErr);
        const { error: inErr } = await adminClient.rpc("apply_stock_movement", {
          p_variant_id: body.variantId,
          p_warehouse_id: warehouseId,
          p_location_id: body.locationId,
          p_stock_condition: body.recordType,
          p_movement_type: body.recordType === "DAMAGED" ? "DAMAGE_IN" : "LOSS_IN",
          p_quantity_delta_pcs: body.quantityPcs,
          p_unit_cost_usd_snapshot: costSnapshot,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_reference_type: "DAMAGED_LOST",
          p_reference_id: null,
          p_reference_number: recordNumber,
          p_reason_id: reasonRow.id,
          p_reason_snapshot: null,
          p_notes: body.inspectionNotes || null,
          p_actor_user_id: auth.userId
        });
        if (inErr) throw mapPostgresError(inErr);
        const { data: rec, error: recErr } = await adminClient.from("damaged_lost_records").insert({
          record_number: recordNumber,
          record_type: body.recordType,
          variant_id: body.variantId,
          warehouse_id: warehouseId,
          location_id: body.locationId,
          quantity_pcs: body.quantityPcs,
          unit_cost_usd_snapshot: costSnapshot,
          fx_rate_snapshot: fxRateUsdToKhr,
          reason_id: reasonRow.id,
          reason_snapshot: {
            code: reasonRow.code,
            nameEn: reasonRow.name_en,
            nameKm: reasonRow.name_km
          },
          status: body.inspectionNotes ? "INSPECTED" : "RECORDED",
          inspection_notes: body.inspectionNotes || null,
          inspected_by: body.inspectionNotes ? auth.userId : null,
          inspected_at: body.inspectionNotes ? (/* @__PURE__ */ new Date()).toISOString() : null,
          reported_by: auth.userId
        }).select("id, record_number").single();
        if (recErr || !rec) throw mapPostgresError(recErr);
        await writePhase3Audit({
          actorUserId: auth.userId,
          action: "STOCK_ADJUSTMENT",
          module: "damaged_lost",
          recordId: rec.id,
          afterValue: {
            recordNumber: rec.record_number,
            recordType: body.recordType,
            quantityPcs: body.quantityPcs
          }
        });
        res.status(201).json({ ok: true, id: rec.id, recordNumber: rec.record_number });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/damaged-lost/:id/repair-requests",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const dlId = requireUuid(req.params.id);
        const body = parseWithAppError(repairRequestCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: dl } = await adminClient.from("damaged_lost_records").select("*").eq("id", dlId).single();
        if (!dl || dl.record_type !== "DAMAGED") {
          throw new AppError("NOT_FOUND");
        }
        const remaining = dl.quantity_pcs - dl.recovered_pcs - dl.failed_loss_pcs;
        if (body.quantityPcs > remaining) {
          throw new AppError("VALIDATION_FAILED", {
            details: { quantityPcs: ["Quantity exceeds remaining damaged balance"] }
          });
        }
        const { data: rr, error } = await adminClient.from("repair_requests").insert({
          damaged_lost_id: dlId,
          quantity_pcs: body.quantityPcs,
          estimated_repair_cost_usd: body.estimatedRepairCostUsd,
          notes: body.notes || null,
          requested_by: auth.userId
        }).select("id").single();
        if (error || !rr) throw mapPostgresError(error);
        await adminClient.from("damaged_lost_records").update({ status: "REPAIR_REQUESTED" }).eq("id", dlId);
        res.status(201).json({ ok: true, id: rr.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/repair-requests/:id/approve",
    requireAuthAndPermission("inventory.approve"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const rrId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: rr } = await adminClient.from("repair_requests").select("*").eq("id", rrId).single();
        if (!rr) throw new AppError("NOT_FOUND");
        assertNotSelfApproval(rr.requested_by, auth.userId);
        await adminClient.from("repair_requests").update({
          status: "APPROVED",
          approved_by: auth.userId,
          approved_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", rrId);
        await adminClient.from("damaged_lost_records").update({ status: "REPAIR_APPROVED" }).eq("id", rr.damaged_lost_id);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/repair-requests/:id/complete",
    requireAuthAndPermission("inventory.approve"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const rrId = requireUuid(req.params.id);
        const body = parseWithAppError(repairCompleteSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: rr } = await adminClient.from("repair_requests").select("*, damaged_lost_records(*)").eq("id", rrId).single();
        if (!rr) throw new AppError("NOT_FOUND");
        if (rr.status !== "APPROVED") {
          throw new AppError("VALIDATION_FAILED", {
            details: { status: ["Repair request must be approved before inspection completion"] }
          });
        }
        const dl = rr.damaged_lost_records;
        const { error: dmgOutErr } = await adminClient.rpc("apply_stock_movement", {
          p_variant_id: dl.variant_id,
          p_warehouse_id: dl.warehouse_id,
          p_location_id: dl.location_id,
          p_stock_condition: "DAMAGED",
          p_movement_type: "ADJUSTMENT_OUT",
          p_quantity_delta_pcs: -rr.quantity_pcs,
          p_unit_cost_usd_snapshot: Number(dl.unit_cost_usd_snapshot),
          p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          p_reference_type: "REPAIR_INSPECTION",
          p_reference_id: rr.id,
          p_reference_number: dl.record_number,
          p_reason_id: null,
          p_reason_snapshot: null,
          p_notes: body.inspectionNotes || body.outcome,
          p_actor_user_id: auth.userId
        });
        if (dmgOutErr) throw mapPostgresError(dmgOutErr);
        if (body.outcome === "PASSED_INSPECTION") {
          const { error: availInErr } = await adminClient.rpc("apply_stock_movement", {
            p_variant_id: dl.variant_id,
            p_warehouse_id: dl.warehouse_id,
            p_location_id: dl.location_id,
            p_stock_condition: "AVAILABLE",
            p_movement_type: "REPAIR_RECOVER_IN",
            p_quantity_delta_pcs: rr.quantity_pcs,
            p_unit_cost_usd_snapshot: Number(dl.unit_cost_usd_snapshot),
            p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
            p_reference_type: "REPAIR_INSPECTION",
            p_reference_id: rr.id,
            p_reference_number: dl.record_number,
            p_reason_id: null,
            p_reason_snapshot: null,
            p_notes: body.inspectionNotes || "Repaired and passed inspection",
            p_actor_user_id: auth.userId
          });
          if (availInErr) throw mapPostgresError(availInErr);
          await adminClient.from("damaged_lost_records").update({
            recovered_pcs: dl.recovered_pcs + rr.quantity_pcs,
            status: "REPAIRED_RETURNED"
          }).eq("id", dl.id);
        } else {
          await adminClient.from("damaged_lost_records").update({
            failed_loss_pcs: dl.failed_loss_pcs + rr.quantity_pcs,
            status: "FAILED_LOSS"
          }).eq("id", dl.id);
        }
        await adminClient.from("repair_requests").update({
          status: body.outcome,
          actual_repair_cost_usd: body.actualRepairCostUsd,
          inspected_by: auth.userId,
          inspected_at: (/* @__PURE__ */ new Date()).toISOString(),
          inspection_notes: body.inspectionNotes || null
        }).eq("id", rrId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/damaged-lost/:id/recoveries",
    requireAuthAndPermission("inventory.adjust"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const dlId = requireUuid(req.params.id);
        const body = parseWithAppError(lostRecoveryCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: dl } = await adminClient.from("damaged_lost_records").select("*").eq("id", dlId).single();
        if (!dl || dl.record_type !== "LOST") {
          throw new AppError("NOT_FOUND");
        }
        const unrecovered = dl.quantity_pcs - dl.recovered_pcs;
        if (body.quantityPcs > unrecovered) {
          throw new AppError("CONFLICT_DUPLICATE", {
            messages: {
              en: "Recovery quantity exceeds remaining unrecovered lost stock.",
              km: "\u1785\u17C6\u1793\u17BD\u1793\u1791\u17C6\u1793\u17B7\u1789\u179F\u17D2\u178A\u17B6\u179A\u17A1\u17BE\u1784\u179C\u17B7\u1789\u179B\u17BE\u179F\u1785\u17C6\u1793\u17BD\u1793\u1794\u17B6\u178F\u17CB\u1794\u1784\u17CB\u178A\u17C2\u179B\u1793\u17C5\u179F\u179B\u17CB\u17D4"
            }
          });
        }
        const { data: recReq, error } = await adminClient.from("lost_stock_recoveries").insert({
          damaged_lost_id: dlId,
          quantity_pcs: body.quantityPcs,
          restored_cost_usd_snapshot: dl.unit_cost_usd_snapshot,
          notes: body.notes || null,
          requested_by: auth.userId
        }).select("id").single();
        if (error || !recReq) throw mapPostgresError(error);
        await adminClient.from("damaged_lost_records").update({ status: "RECOVERY_REQUESTED" }).eq("id", dlId);
        res.status(201).json({ ok: true, id: recReq.id });
      } catch (error) {
        next(error);
      }
    }
  );
  router.post(
    "/inventory/recoveries/:id/approve",
    requireAuthAndPermission("inventory.approve"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const recId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: recovery } = await adminClient.from("lost_stock_recoveries").select("*, damaged_lost_records(*)").eq("id", recId).single();
        if (!recovery) throw new AppError("NOT_FOUND");
        if (recovery.status !== "REQUESTED") throw new AppError("CONFLICT_DUPLICATE");
        assertNotSelfApproval(recovery.requested_by, auth.userId);
        const dl = recovery.damaged_lost_records;
        if (dl.recovered_pcs + recovery.quantity_pcs > dl.quantity_pcs) {
          throw new AppError("CONFLICT_DUPLICATE");
        }
        const { data: adjNum, error: seqErr } = await adminClient.rpc(
          "generate_next_document_number",
          { p_document_type: "STOCK_ADJUSTMENT" }
        );
        if (seqErr || !adjNum) throw mapPostgresError(seqErr);
        const { data: recoveryReason } = await adminClient.from("variance_reasons").select("*").eq("category", "RECOVERY").limit(1).maybeSingle();
        const restoredCost = Number(recovery.restored_cost_usd_snapshot);
        const lineUsd = Number((recovery.quantity_pcs * restoredCost).toFixed(4));
        const { data: adj, error: adjErr } = await adminClient.from("stock_adjustments").insert({
          adjustment_number: String(adjNum),
          adjustment_kind: "DAMAGE_LOSS_REVERSAL",
          status: "APPROVED",
          requires_approval: true,
          fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          total_surplus_usd: lineUsd,
          reason_id: recoveryReason?.id ?? null,
          notes: `Found lost stock recovery from ${dl.record_number}`,
          requested_by: recovery.requested_by,
          approved_by: auth.userId,
          approved_at: (/* @__PURE__ */ new Date()).toISOString(),
          posted_at: (/* @__PURE__ */ new Date()).toISOString()
        }).select("id").single();
        if (adjErr || !adj) throw mapPostgresError(adjErr);
        const { error: lostOutErr } = await adminClient.rpc("apply_stock_movement", {
          p_variant_id: dl.variant_id,
          p_warehouse_id: dl.warehouse_id,
          p_location_id: dl.location_id,
          p_stock_condition: "LOST",
          p_movement_type: "ADJUSTMENT_OUT",
          p_quantity_delta_pcs: -recovery.quantity_pcs,
          p_unit_cost_usd_snapshot: restoredCost,
          p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          p_reference_type: "LOST_RECOVERY",
          p_reference_id: adj.id,
          p_reference_number: String(adjNum),
          p_reason_id: recoveryReason?.id ?? null,
          p_reason_snapshot: null,
          p_notes: `Recovery from ${dl.record_number}`,
          p_actor_user_id: auth.userId
        });
        if (lostOutErr) throw mapPostgresError(lostOutErr);
        const { error: availInErr } = await adminClient.rpc("apply_stock_movement", {
          p_variant_id: dl.variant_id,
          p_warehouse_id: dl.warehouse_id,
          p_location_id: dl.location_id,
          p_stock_condition: "AVAILABLE",
          p_movement_type: "LOST_RECOVER_IN",
          p_quantity_delta_pcs: recovery.quantity_pcs,
          p_unit_cost_usd_snapshot: restoredCost,
          p_fx_rate_snapshot: Number(dl.fx_rate_snapshot),
          p_reference_type: "LOST_RECOVERY",
          p_reference_id: adj.id,
          p_reference_number: String(adjNum),
          p_reason_id: recoveryReason?.id ?? null,
          p_reason_snapshot: null,
          p_notes: `Found lost stock restored at cost $${restoredCost}`,
          p_actor_user_id: auth.userId
        });
        if (availInErr) throw mapPostgresError(availInErr);
        await adminClient.from("lost_stock_recoveries").update({
          status: "APPROVED",
          reversal_adjustment_id: adj.id,
          approved_by: auth.userId,
          approved_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", recId);
        await adminClient.from("damaged_lost_records").update({
          recovered_pcs: dl.recovered_pcs + recovery.quantity_pcs,
          status: "RECOVERED"
        }).eq("id", dl.id);
        res.json({ ok: true, reversalAdjustmentNumber: String(adjNum) });
      } catch (error) {
        next(error);
      }
    }
  );
  return router;
}

// src/modules/purchasing/routes.ts
import { Router as Router6 } from "express";

// src/lib/utils/purchasing.ts
function round42(value) {
  return Math.round((value + Number.EPSILON) * 1e4) / 1e4;
}
function round22(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
function computeBudgetAvailableUsd(totalBudgetUsd, actualSpendUsd, reservedAmountUsd) {
  return round42(totalBudgetUsd - actualSpendUsd - reservedAmountUsd);
}
function computeShippingResponsibility(params) {
  const total = Math.max(0, round42(params.totalChargeUsd));
  if (params.responsibility === "SHOP") {
    return {
      shopSharePct: 100,
      shopShareUsd: total,
      supplierShareUsd: 0
    };
  }
  if (params.responsibility === "SUPPLIER") {
    return {
      shopSharePct: 0,
      shopShareUsd: 0,
      supplierShareUsd: total
    };
  }
  if (total === 0) {
    return { shopSharePct: 0, shopShareUsd: 0, supplierShareUsd: 0 };
  }
  if (typeof params.shopShareUsd === "number" && !Number.isNaN(params.shopShareUsd)) {
    const clampedShop = Math.min(total, Math.max(0, round42(params.shopShareUsd)));
    const supplier2 = round42(total - clampedShop);
    const pct2 = round42(clampedShop / total * 100);
    return {
      shopSharePct: pct2,
      shopShareUsd: clampedShop,
      supplierShareUsd: supplier2
    };
  }
  const pct = Math.min(100, Math.max(0, round42(params.shopSharePct ?? 50)));
  const shop = round42(total * pct / 100);
  const supplier = round42(total - shop);
  return {
    shopSharePct: pct,
    shopShareUsd: shop,
    supplierShareUsd: supplier
  };
}
function allocateCostDeterministically(totalAmountUsd, lines, method) {
  const target = Math.max(0, round42(totalAmountUsd));
  if (lines.length === 0) {
    return [];
  }
  if (target === 0) {
    return lines.map((line) => ({ id: line.id, variantId: line.variantId, allocatedUsd: 0 }));
  }
  const getRawWeight = (line, m) => {
    if (m === "BY_VALUE") return Math.max(0, line.purchaseValueUsd);
    if (m === "BY_WEIGHT") return Math.max(0, line.totalWeightKg);
    return Math.max(0, line.qtyPcs);
  };
  let effectiveMethod = method;
  let weights = lines.map((line) => getRawWeight(line, effectiveMethod));
  let totalWeight = weights.reduce((sum, w) => sum + w, 0);
  if (totalWeight <= 0 && effectiveMethod !== "BY_QTY") {
    effectiveMethod = "BY_QTY";
    weights = lines.map((line) => getRawWeight(line, "BY_QTY"));
    totalWeight = weights.reduce((sum, w) => sum + w, 0);
  }
  if (totalWeight <= 0) {
    return lines.map((line) => ({ id: line.id, variantId: line.variantId, allocatedUsd: 0 }));
  }
  const results = lines.map((line) => ({
    id: line.id,
    variantId: line.variantId,
    allocatedUsd: 0
  }));
  let lastPositiveIdx = -1;
  let runningSum = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const w = weights[i] ?? 0;
    if (w > 0) {
      lastPositiveIdx = i;
    }
    const share = round42(target * w / totalWeight);
    const targetResult = results[i];
    if (targetResult) {
      targetResult.allocatedUsd = share;
    }
    runningSum = round42(runningSum + share);
  }
  const remainder = round42(target - runningSum);
  if (remainder !== 0 && lastPositiveIdx >= 0) {
    const lastResult = results[lastPositiveIdx];
    if (lastResult) {
      lastResult.allocatedUsd = round42(Math.max(0, lastResult.allocatedUsd + remainder));
    }
  }
  return results;
}
function matchCostVarianceRule(context, rules) {
  const active = rules.filter((r) => r.isActive);
  if (active.length === 0) return null;
  const sortByPriority = (a, b) => a.priority - b.priority;
  const productRule = active.filter((r) => r.scopeType === "PRODUCT" && r.productId === context.productId).sort(sortByPriority)[0];
  if (productRule) return productRule;
  if (context.categoryId) {
    const categoryRule = active.filter((r) => r.scopeType === "CATEGORY" && r.categoryId === context.categoryId).sort(sortByPriority)[0];
    if (categoryRule) return categoryRule;
  }
  const supplierRule = active.filter((r) => r.scopeType === "SUPPLIER" && r.supplierId === context.supplierId).sort(sortByPriority)[0];
  if (supplierRule) return supplierRule;
  return active.filter((r) => r.scopeType === "DEFAULT" || r.isDefault).sort(sortByPriority)[0] ?? null;
}
function evaluateCostVariance(params) {
  const diffUsd = round42(Math.abs(params.receivedUnitCostUsd - params.orderedUnitCostUsd));
  const diffPct = params.orderedUnitCostUsd > 0 ? round42(diffUsd / params.orderedUnitCostUsd * 100) : params.receivedUnitCostUsd > 0 ? 100 : 0;
  if (diffUsd === 0) {
    return { diffUsd: 0, diffPct: 0, exceedsThreshold: false };
  }
  if (!params.rule) {
    return { diffUsd, diffPct, exceedsThreshold: true };
  }
  const withinPct = diffPct <= params.rule.pctThreshold;
  const withinFixed = diffUsd <= params.rule.fixedUsdThreshold;
  const exceedsThreshold = !(withinPct && withinFixed);
  return { diffUsd, diffPct, exceedsThreshold };
}
function computePostReceiptAdjustmentImpact(params) {
  const receivedQty = Math.max(0, Math.floor(params.receivedQtyPcs));
  const currentRemaining = Math.max(0, Math.floor(params.currentRemainingQtyPcs));
  const effectiveRemainingQtyPcs = Math.min(receivedQty, currentRemaining);
  const soldQtyPcs = Math.max(0, receivedQty - effectiveRemainingQtyPcs);
  const delta = params.newUnitCostUsd - params.oldUnitCostUsd;
  return {
    effectiveRemainingQtyPcs,
    soldQtyPcs,
    remainingInventoryImpactUsd: round42(effectiveRemainingQtyPcs * delta),
    soldCogsImpactUsd: round42(soldQtyPcs * delta),
    totalImpactUsd: round42(receivedQty * delta)
  };
}

// src/modules/purchasing/routes.ts
async function writePurchasingAudit(params) {
  const actionMap = {
    SUPPLIER_CREATED: "CREATE",
    SUPPLIER_UPDATED: "UPDATE",
    PURCHASE_BUDGET_CREATED: "CREATE",
    PURCHASE_BUDGET_UPDATED: "UPDATE",
    COST_VARIANCE_RULE_CREATED: "SETTINGS_CHANGE",
    PURCHASE_ORDER_CREATED: "PURCHASE",
    PURCHASE_ORDER_DRAFT_UPDATED: "UPDATE",
    PURCHASE_ORDER_NONFINANCIAL_UPDATED: "UPDATE",
    PURCHASE_ORDER_SUBMITTED: "PURCHASE",
    PURCHASE_ORDER_APPROVED: "PURCHASE",
    PURCHASE_ORDER_REJECTED: "PURCHASE",
    PURCHASE_ORDER_CLOSED_EARLY: "PURCHASE",
    PURCHASE_ORDER_CANCELLED: "PURCHASE",
    PO_REVISION_REQUESTED: "UPDATE",
    PO_REVISION_APPROVED: "PURCHASE",
    PURCHASE_SHIPMENT_CREATED: "PURCHASE",
    SHIPPING_PAYMENT_RECORDED: "PAYMENT",
    ADDITIONAL_CHARGE_CREATED: "PURCHASE",
    PURCHASE_RECEIPT_VARIANCE_HOLD: "PURCHASE",
    PURCHASE_RECEIPT_CONFIRMED: "PURCHASE",
    PURCHASE_RECEIPT_VARIANCE_APPROVED: "PURCHASE",
    POST_COST_ADJUSTMENT_REQUESTED: "STOCK_ADJUSTMENT",
    POST_COST_ADJUSTMENT_APPROVED: "STOCK_ADJUSTMENT",
    PURCHASE_RETURN_CREATED: "PURCHASE"
  };
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: actionMap[params.action] ?? "PURCHASE",
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.action, actorEmail: params.actorEmail }
  });
}
async function allocateDocumentNumber(documentType, prefixFallback) {
  const adminClient = createServerAdminSupabaseClient();
  const year = (/* @__PURE__ */ new Date()).getUTCFullYear();
  const { data, error } = await adminClient.rpc("generate_next_document_number", {
    p_document_type: documentType,
    p_year: year
  });
  if (!error && typeof data === "string" && data.length > 0) {
    return data;
  }
  return `${prefixFallback}-${year}-${Date.now().toString().slice(-6)}`;
}
function toUsdAndKhr(amount, currencyCode, fxRate) {
  if (currencyCode === "KHR") {
    return {
      usd: round42(amount / fxRate),
      khr: round22(amount)
    };
  }
  return {
    usd: round42(amount),
    khr: round22(amount * fxRate)
  };
}
function createPhase4PurchasingRouter() {
  const router = Router6();
  router.get(
    "/suppliers",
    requireAuthAndPermission("purchases.view"),
    async (req, res, next) => {
      try {
        const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: suppliers, error }, { data: ledger }] = await Promise.all([
          adminClient.from("suppliers").select("*").order("name_en", { ascending: true }),
          adminClient.from("supplier_ledger_entries").select("supplier_id, entry_type, amount_usd")
        ]);
        if (error) throw mapPostgresError(error);
        const balanceMap = /* @__PURE__ */ new Map();
        const purchasedMap = /* @__PURE__ */ new Map();
        for (const row of ledger ?? []) {
          const sid = row.supplier_id;
          const amt = Number(row.amount_usd ?? 0);
          balanceMap.set(sid, round42((balanceMap.get(sid) ?? 0) + amt));
          if (row.entry_type === "RECEIPT_PAYABLE") {
            purchasedMap.set(sid, round42((purchasedMap.get(sid) ?? 0) + amt));
          }
        }
        const mapped = (suppliers ?? []).map((s) => ({
          id: s.id,
          code: s.code,
          nameEn: s.name_en,
          nameKm: s.name_km,
          contactName: s.contact_name,
          phone: s.phone,
          email: s.email,
          addressEn: s.address_en,
          addressKm: s.address_km,
          paymentTermsDays: Number(s.payment_terms_days ?? 0),
          notes: s.notes,
          isActive: Boolean(s.is_active),
          payableBalanceUsd: balanceMap.get(s.id) ?? 0,
          totalPurchasedUsd: purchasedMap.get(s.id) ?? 0,
          createdAt: s.created_at
        })).filter((s) => {
          if (!search) return true;
          return s.code.toLowerCase().includes(search) || s.nameEn.toLowerCase().includes(search) || s.nameKm.toLowerCase().includes(search) || (s.phone ?? "").toLowerCase().includes(search);
        });
        res.json({ ok: true, suppliers: mapped });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/suppliers/:id",
    requireAuthAndPermission("purchases.view"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: supplier, error },
          { data: orders },
          { data: ledger }
        ] = await Promise.all([
          adminClient.from("suppliers").select("*").eq("id", id).maybeSingle(),
          adminClient.from("purchase_orders").select("id, po_number, status, currency_code, subtotal_usd, created_at").eq("supplier_id", id).order("created_at", { ascending: false }).limit(50),
          adminClient.from("supplier_ledger_entries").select("*").eq("supplier_id", id).order("created_at", { ascending: false }).limit(100)
        ]);
        if (error) throw mapPostgresError(error);
        if (!supplier) throw new AppError("NOT_FOUND");
        const payableBalanceUsd = round42(
          (ledger ?? []).reduce((sum, entry) => sum + Number(entry.amount_usd ?? 0), 0)
        );
        res.json({
          ok: true,
          supplier: {
            id: supplier.id,
            code: supplier.code,
            nameEn: supplier.name_en,
            nameKm: supplier.name_km,
            contactName: supplier.contact_name,
            phone: supplier.phone,
            email: supplier.email,
            addressEn: supplier.address_en,
            addressKm: supplier.address_km,
            paymentTermsDays: Number(supplier.payment_terms_days ?? 0),
            notes: supplier.notes,
            isActive: Boolean(supplier.is_active),
            payableBalanceUsd
          },
          purchaseHistory: orders ?? [],
          ledgerHistory: ledger ?? []
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/suppliers",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(supplierCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("suppliers").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          contact_name: body.contactName || null,
          phone: body.phone || null,
          email: body.email || null,
          address_en: body.addressEn || null,
          address_km: body.addressKm || null,
          payment_terms_days: body.paymentTermsDays,
          notes: body.notes || null,
          is_active: body.isActive,
          created_by: req.auth.profile.id
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "SUPPLIER_CREATED",
          module: "purchasing",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, supplier: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/suppliers/:id",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(supplierUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from("suppliers").select("*").eq("id", id).maybeSingle();
        if (!before) throw new AppError("NOT_FOUND");
        const patch = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (body.code !== void 0) patch.code = body.code.toUpperCase();
        if (body.nameEn !== void 0) patch.name_en = body.nameEn;
        if (body.nameKm !== void 0) patch.name_km = body.nameKm;
        if (body.contactName !== void 0) patch.contact_name = body.contactName || null;
        if (body.phone !== void 0) patch.phone = body.phone || null;
        if (body.email !== void 0) patch.email = body.email || null;
        if (body.addressEn !== void 0) patch.address_en = body.addressEn || null;
        if (body.addressKm !== void 0) patch.address_km = body.addressKm || null;
        if (body.paymentTermsDays !== void 0) patch.payment_terms_days = body.paymentTermsDays;
        if (body.notes !== void 0) patch.notes = body.notes || null;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { data, error } = await adminClient.from("suppliers").update(patch).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "SUPPLIER_UPDATED",
          module: "purchasing",
          recordId: id,
          beforeValue: before,
          afterValue: data
        });
        res.json({ ok: true, supplier: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/purchase-budgets",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_budgets").select("*, categories(name_en, name_km)").order("period_year", { ascending: false }).order("period_number", { ascending: false });
        if (error) throw mapPostgresError(error);
        const budgets = (data ?? []).map((b) => {
          const cat = b.categories;
          const total = Number(b.total_budget_usd ?? 0);
          const reserved = Number(b.reserved_amount_usd ?? 0);
          const actual = Number(b.actual_spend_usd ?? 0);
          return {
            id: b.id,
            nameEn: b.name_en,
            nameKm: b.name_km,
            periodType: b.period_type,
            periodYear: b.period_year,
            periodNumber: b.period_number,
            categoryId: b.category_id,
            categoryNameEn: cat?.name_en ?? null,
            categoryNameKm: cat?.name_km ?? null,
            totalBudgetUsd: total,
            reservedAmountUsd: reserved,
            actualSpendUsd: actual,
            availableBudgetUsd: computeBudgetAvailableUsd(total, actual, reserved),
            isActive: Boolean(b.is_active)
          };
        });
        res.json({ ok: true, budgets });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-budgets",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(purchaseBudgetCreateSchema, req.body);
        if (body.periodType === "ANNUAL" && body.periodNumber !== 1) {
          throw new AppError("VALIDATION_FAILED", {
            details: { periodNumber: ["Annual budgets must use periodNumber = 1"] }
          });
        }
        if (body.periodType === "QUARTERLY" && body.periodNumber > 4) {
          throw new AppError("VALIDATION_FAILED", {
            details: { periodNumber: ["Quarterly budgets must use periodNumber 1..4"] }
          });
        }
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_budgets").insert({
          name_en: body.nameEn,
          name_km: body.nameKm,
          period_type: body.periodType,
          period_year: body.periodYear,
          period_number: body.periodNumber,
          category_id: body.categoryId || null,
          total_budget_usd: round42(body.totalBudgetUsd),
          is_active: body.isActive,
          created_by: req.auth.profile.id
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_BUDGET_CREATED",
          module: "purchasing",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, budget: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/purchase-budgets/:id",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(purchaseBudgetUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: before } = await adminClient.from("purchase_budgets").select("*").eq("id", id).maybeSingle();
        if (!before) throw new AppError("NOT_FOUND");
        if (body.totalBudgetUsd !== void 0 && body.totalBudgetUsd < Number(before.actual_spend_usd) + Number(before.reserved_amount_usd)) {
          throw new AppError("BUDGET_EXCEEDED");
        }
        const patch = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (body.nameEn !== void 0) patch.name_en = body.nameEn;
        if (body.nameKm !== void 0) patch.name_km = body.nameKm;
        if (body.totalBudgetUsd !== void 0) patch.total_budget_usd = round42(body.totalBudgetUsd);
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { data, error } = await adminClient.from("purchase_budgets").update(patch).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_BUDGET_UPDATED",
          module: "purchasing",
          recordId: id,
          beforeValue: before,
          afterValue: data
        });
        res.json({ ok: true, budget: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/cost-variance-rules",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("cost_variance_rules").select("*").order("priority", { ascending: true });
        if (error) throw mapPostgresError(error);
        const rules = (data ?? []).map((r) => ({
          id: r.id,
          nameEn: r.name_en,
          nameKm: r.name_km,
          scopeType: r.scope_type,
          supplierId: r.supplier_id,
          categoryId: r.category_id,
          productId: r.product_id,
          pctThreshold: Number(r.pct_threshold),
          fixedUsdThreshold: Number(r.fixed_usd_threshold),
          priority: Number(r.priority),
          isDefault: Boolean(r.is_default),
          isActive: Boolean(r.is_active)
        }));
        res.json({ ok: true, rules });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/cost-variance-rules",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(costVarianceRuleCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("cost_variance_rules").insert({
          name_en: body.nameEn,
          name_km: body.nameKm,
          scope_type: body.scopeType,
          supplier_id: body.supplierId || null,
          category_id: body.categoryId || null,
          product_id: body.productId || null,
          pct_threshold: body.pctThreshold,
          fixed_usd_threshold: body.fixedUsdThreshold,
          priority: body.priority,
          is_default: body.isDefault,
          is_active: body.isActive
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "COST_VARIANCE_RULE_CREATED",
          module: "purchasing",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, rule: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/purchase-orders",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: orders, error },
          { data: items },
          { data: revisions }
        ] = await Promise.all([
          adminClient.from("purchase_orders").select(
            "*, suppliers(code, name_en, name_km), purchase_budgets(name_en, name_km), creator:user_profiles!purchase_orders_created_by_fkey(email, full_name_en), buyer:user_profiles!purchase_orders_assigned_buyer_id_fkey(email, full_name_en)"
          ).order("created_at", { ascending: false }).limit(100),
          adminClient.from("purchase_order_items").select("*, product_variants(sku, product_id, products(name_en, name_km, category_id, weight_kg), colors(name_en, name_km), sizes(code))"),
          adminClient.from("purchase_order_revisions").select("*").order("revision_number", { ascending: false })
        ]);
        if (error) throw mapPostgresError(error);
        const itemsByPo = /* @__PURE__ */ new Map();
        for (const item of items ?? []) {
          const list = itemsByPo.get(item.purchase_order_id) ?? [];
          list.push(item);
          itemsByPo.set(item.purchase_order_id, list);
        }
        const revisionsByPo = /* @__PURE__ */ new Map();
        for (const rev of revisions ?? []) {
          const list = revisionsByPo.get(rev.purchase_order_id) ?? [];
          list.push(rev);
          revisionsByPo.set(rev.purchase_order_id, list);
        }
        const enriched = (orders ?? []).map((o) => ({
          ...o,
          items: itemsByPo.get(o.id) ?? [],
          revisions: revisionsByPo.get(o.id) ?? []
        }));
        res.json({ ok: true, purchaseOrders: enriched });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(purchaseOrderCreateSchema, req.body);
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();
        const poNumber = await allocateDocumentNumber("PURCHASE_ORDER", "PO");
        const adminClient = createServerAdminSupabaseClient();
        const normalizedItems = body.items.map((item) => {
          const { usd, khr } = toUsdAndKhr(item.unitCost, body.currencyCode, fxRateUsdToKhr);
          const lineTotalUsd = round42(usd * item.orderedQtyPcs);
          return {
            variant_id: item.variantId,
            ordered_qty_pcs: item.orderedQtyPcs,
            unit_cost_usd: usd,
            unit_cost_khr: khr,
            line_total_usd: lineTotalUsd,
            notes: item.notes || null
          };
        });
        const subtotalUsd = round42(
          normalizedItems.reduce((sum, item) => sum + item.line_total_usd, 0)
        );
        const initialStatus = body.submitImmediately ? "SUBMITTED" : "DRAFT";
        const nowIso = (/* @__PURE__ */ new Date()).toISOString();
        const { data: po, error: poErr } = await adminClient.from("purchase_orders").insert({
          po_number: poNumber,
          supplier_id: body.supplierId,
          assigned_buyer_id: body.assignedBuyerId || null,
          budget_id: body.budgetId || null,
          warehouse_id: warehouseId,
          status: initialStatus,
          currency_code: body.currencyCode,
          fx_rate_snapshot: fxRateUsdToKhr,
          subtotal_usd: subtotalUsd,
          expected_delivery_date: body.expectedDeliveryDate || null,
          notes: body.notes || null,
          attachment_url: body.attachmentUrl || null,
          created_by: req.auth.profile.id,
          submitted_by: body.submitImmediately ? req.auth.profile.id : null,
          submitted_at: body.submitImmediately ? nowIso : null
        }).select("*").single();
        if (poErr) throw mapPostgresError(poErr);
        const { error: itemsErr } = await adminClient.from("purchase_order_items").insert(
          normalizedItems.map((it) => ({
            purchase_order_id: po.id,
            ...it
          }))
        );
        if (itemsErr) throw mapPostgresError(itemsErr);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_CREATED",
          module: "purchasing",
          recordId: po.id,
          afterValue: { po, items: normalizedItems }
        });
        res.status(201).json({ ok: true, purchaseOrder: po });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/purchase-orders/:id",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing, error: exErr } = await adminClient.from("purchase_orders").select("*").eq("id", id).maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!existing) throw new AppError("NOT_FOUND");
        if (existing.status === "DRAFT" || existing.status === "REJECTED") {
          const body = parseWithAppError(purchaseOrderDraftUpdateSchema, req.body);
          const { fxRateUsdToKhr } = await getActiveStoreSettings();
          const currency = body.currencyCode ?? existing.currency_code;
          const patch2 = {
            updated_at: (/* @__PURE__ */ new Date()).toISOString(),
            currency_code: currency
          };
          if (body.supplierId !== void 0) patch2.supplier_id = body.supplierId;
          if (body.assignedBuyerId !== void 0) patch2.assigned_buyer_id = body.assignedBuyerId || null;
          if (body.budgetId !== void 0) patch2.budget_id = body.budgetId || null;
          if (body.expectedDeliveryDate !== void 0) patch2.expected_delivery_date = body.expectedDeliveryDate || null;
          if (body.notes !== void 0) patch2.notes = body.notes || null;
          if (body.attachmentUrl !== void 0) patch2.attachment_url = body.attachmentUrl || null;
          if (body.items) {
            const normalizedItems = body.items.map((item) => {
              const { usd, khr } = toUsdAndKhr(item.unitCost, currency, fxRateUsdToKhr);
              return {
                purchase_order_id: id,
                variant_id: item.variantId,
                ordered_qty_pcs: item.orderedQtyPcs,
                unit_cost_usd: usd,
                unit_cost_khr: khr,
                line_total_usd: round42(usd * item.orderedQtyPcs),
                notes: item.notes || null
              };
            });
            patch2.subtotal_usd = round42(
              normalizedItems.reduce((sum, item) => sum + item.line_total_usd, 0)
            );
            await adminClient.from("purchase_order_items").delete().eq("purchase_order_id", id);
            const { error: insErr } = await adminClient.from("purchase_order_items").insert(normalizedItems);
            if (insErr) throw mapPostgresError(insErr);
          }
          const { data: updated2, error: upErr2 } = await adminClient.from("purchase_orders").update(patch2).eq("id", id).select("*").single();
          if (upErr2) throw mapPostgresError(upErr2);
          await writePurchasingAudit({
            actorUserId: req.auth.profile.id,
            actorEmail: req.auth.profile.email ?? req.auth.profile.username,
            action: "PURCHASE_ORDER_DRAFT_UPDATED",
            module: "purchasing",
            recordId: id,
            beforeValue: existing,
            afterValue: updated2
          });
          res.json({ ok: true, purchaseOrder: updated2 });
          return;
        }
        const nonFinBody = parseWithAppError(purchaseOrderNonFinancialUpdateSchema, req.body);
        const patch = { updated_at: (/* @__PURE__ */ new Date()).toISOString() };
        if (nonFinBody.assignedBuyerId !== void 0) patch.assigned_buyer_id = nonFinBody.assignedBuyerId || null;
        if (nonFinBody.expectedDeliveryDate !== void 0) patch.expected_delivery_date = nonFinBody.expectedDeliveryDate || null;
        if (nonFinBody.notes !== void 0) patch.notes = nonFinBody.notes || null;
        if (nonFinBody.attachmentUrl !== void 0) patch.attachment_url = nonFinBody.attachmentUrl || null;
        const { data: updated, error: upErr } = await adminClient.from("purchase_orders").update(patch).eq("id", id).select("*").single();
        if (upErr) throw mapPostgresError(upErr);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_NONFINANCIAL_UPDATED",
          module: "purchasing",
          recordId: id,
          beforeValue: existing,
          afterValue: updated
        });
        res.json({ ok: true, purchaseOrder: updated });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders/:id/submit",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: po, error } = await adminClient.from("purchase_orders").update({
          status: "SUBMITTED",
          submitted_by: req.auth.profile.id,
          submitted_at: (/* @__PURE__ */ new Date()).toISOString(),
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).in("status", ["DRAFT", "REJECTED"]).select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!po) throw new AppError("NOT_FOUND");
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_SUBMITTED",
          module: "purchasing",
          recordId: id,
          afterValue: { status: po.status }
        });
        res.json({ ok: true, purchaseOrder: po });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders/:id/approve",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc("approve_purchase_order", {
          p_po_id: id,
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_APPROVED",
          module: "purchasing",
          recordId: id,
          afterValue: data
        });
        res.json({ ok: true, approval: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders/:id/reject",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(poDecisionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const { data: po, error } = await adminClient.from("purchase_orders").update({
          status: "REJECTED",
          rejected_by: req.auth.profile.id,
          rejected_at: (/* @__PURE__ */ new Date()).toISOString(),
          rejection_reason: body.reason || null,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).eq("status", "SUBMITTED").select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!po) throw new AppError("NOT_FOUND");
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_REJECTED",
          module: "purchasing",
          recordId: id,
          afterValue: { rejectionReason: body.reason || null }
        });
        res.json({ ok: true, purchaseOrder: po });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders/:id/close-early",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc("close_or_cancel_purchase_order", {
          p_po_id: id,
          p_target_status: "CLOSED_EARLY",
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_CLOSED_EARLY",
          module: "purchasing",
          recordId: id,
          afterValue: data
        });
        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders/:id/cancel",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc("close_or_cancel_purchase_order", {
          p_po_id: id,
          p_target_status: "CANCELLED",
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_ORDER_CANCELLED",
          module: "purchasing",
          recordId: id,
          afterValue: data
        });
        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-orders/:id/revisions",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const poId = requireUuid(req.params.id);
        const body = parseWithAppError(poRevisionCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: po }, { data: currentItems }, { count: pendingCount }] = await Promise.all([
          adminClient.from("purchase_orders").select("*").eq("id", poId).maybeSingle(),
          adminClient.from("purchase_order_items").select("*").eq("purchase_order_id", poId),
          adminClient.from("purchase_order_revisions").select("id", { count: "exact", head: true }).eq("purchase_order_id", poId).eq("status", "PENDING_APPROVAL")
        ]);
        if (!po) throw new AppError("NOT_FOUND");
        if (!["APPROVED", "PARTIALLY_RECEIVED"].includes(po.status)) {
          throw new AppError("VALIDATION_FAILED");
        }
        if ((pendingCount ?? 0) > 0) {
          throw new AppError("REVISION_PENDING_CONFLICT");
        }
        const fx = Number(po.fx_rate_snapshot ?? 4100);
        const currency = po.currency_code;
        const receivedByVariant = /* @__PURE__ */ new Map();
        for (const row of currentItems ?? []) {
          receivedByVariant.set(row.variant_id, Number(row.received_qty_pcs ?? 0));
        }
        const proposedItems = body.items.map((item) => {
          const alreadyReceived = receivedByVariant.get(item.variantId) ?? 0;
          if (item.orderedQtyPcs < alreadyReceived) {
            throw new AppError("VALIDATION_FAILED", {
              details: {
                items: [`Revised quantity cannot be less than already received (${alreadyReceived} PCS).`]
              }
            });
          }
          const { usd, khr } = toUsdAndKhr(item.unitCost, currency, fx);
          return {
            variantId: item.variantId,
            orderedQtyPcs: item.orderedQtyPcs,
            unitCostUsd: usd,
            unitCostKhr: khr,
            lineTotalUsd: round42(usd * item.orderedQtyPcs),
            notes: item.notes || null
          };
        });
        const proposedSubtotalUsd = round42(
          proposedItems.reduce((sum, it) => sum + it.lineTotalUsd, 0)
        );
        const { data: rev, error: revErr } = await adminClient.from("purchase_order_revisions").insert({
          purchase_order_id: poId,
          revision_number: Number(po.revision_number ?? 1) + 1,
          status: "PENDING_APPROVAL",
          reason: body.reason,
          previous_items: currentItems ?? [],
          proposed_items: proposedItems,
          previous_subtotal_usd: Number(po.subtotal_usd),
          proposed_subtotal_usd: proposedSubtotalUsd,
          requested_by: req.auth.profile.id
        }).select("*").single();
        if (revErr) {
          if (revErr.code === "23505") throw new AppError("REVISION_PENDING_CONFLICT");
          throw mapPostgresError(revErr);
        }
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PO_REVISION_REQUESTED",
          module: "purchasing",
          recordId: rev.id,
          afterValue: rev
        });
        res.status(201).json({ ok: true, revision: rev });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-order-revisions/:id/approve",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const revId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data: rev } = await adminClient.from("purchase_order_revisions").select("*").eq("id", revId).maybeSingle();
        if (!rev) throw new AppError("NOT_FOUND");
        if (rev.status !== "PENDING_APPROVAL") throw new AppError("CONFLICT_DUPLICATE");
        if (rev.requested_by === req.auth.profile.id) throw new AppError("SELF_APPROVAL_FORBIDDEN");
        const { data: po } = await adminClient.from("purchase_orders").select("*").eq("id", rev.purchase_order_id).single();
        const { data: existingItems } = await adminClient.from("purchase_order_items").select("*").eq("purchase_order_id", po.id);
        const existingMap = new Map((existingItems ?? []).map((it) => [it.variant_id, it]));
        const proposed = rev.proposed_items;
        const subtotalDelta = round42(Number(rev.proposed_subtotal_usd) - Number(po.subtotal_usd));
        if (po.budget_id && subtotalDelta > 0) {
          const { data: budget } = await adminClient.from("purchase_budgets").select("*").eq("id", po.budget_id).single();
          const available = computeBudgetAvailableUsd(
            Number(budget.total_budget_usd),
            Number(budget.actual_spend_usd),
            Number(budget.reserved_amount_usd)
          );
          if (available + 1e-4 < subtotalDelta) {
            throw new AppError("BUDGET_EXCEEDED");
          }
          await adminClient.from("purchase_budgets").update({
            reserved_amount_usd: round42(Number(budget.reserved_amount_usd) + subtotalDelta),
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          }).eq("id", budget.id);
        } else if (po.budget_id && subtotalDelta < 0) {
          const { data: budget } = await adminClient.from("purchase_budgets").select("*").eq("id", po.budget_id).single();
          const release = Math.min(Number(po.reserved_budget_usd), Math.abs(subtotalDelta));
          await adminClient.from("purchase_budgets").update({
            reserved_amount_usd: Math.max(0, round42(Number(budget.reserved_amount_usd) - release)),
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          }).eq("id", budget.id);
        }
        for (const pItem of proposed) {
          const prev = existingMap.get(pItem.variantId);
          if (prev) {
            await adminClient.from("purchase_order_items").update({
              ordered_qty_pcs: pItem.orderedQtyPcs,
              unit_cost_usd: pItem.unitCostUsd,
              unit_cost_khr: pItem.unitCostKhr,
              line_total_usd: pItem.lineTotalUsd,
              notes: pItem.notes,
              updated_at: (/* @__PURE__ */ new Date()).toISOString()
            }).eq("id", prev.id);
          } else {
            await adminClient.from("purchase_order_items").insert({
              purchase_order_id: po.id,
              variant_id: pItem.variantId,
              ordered_qty_pcs: pItem.orderedQtyPcs,
              unit_cost_usd: pItem.unitCostUsd,
              unit_cost_khr: pItem.unitCostKhr,
              line_total_usd: pItem.lineTotalUsd,
              notes: pItem.notes
            });
          }
        }
        await adminClient.from("purchase_orders").update({
          subtotal_usd: Number(rev.proposed_subtotal_usd),
          reserved_budget_usd: po.budget_id ? Math.max(0, round42(Number(po.reserved_budget_usd) + subtotalDelta)) : 0,
          revision_number: rev.revision_number,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", po.id);
        const { data: updatedRev } = await adminClient.from("purchase_order_revisions").update({
          status: "APPROVED",
          approved_by: req.auth.profile.id,
          approved_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", revId).select("*").single();
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PO_REVISION_APPROVED",
          module: "purchasing",
          recordId: revId,
          afterValue: updatedRev
        });
        res.json({ ok: true, revision: updatedRev });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-order-revisions/:id/reject",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const revId = requireUuid(req.params.id);
        const body = parseWithAppError(poDecisionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const { data: updated, error } = await adminClient.from("purchase_order_revisions").update({
          status: "REJECTED",
          approved_by: req.auth.profile.id,
          approved_at: (/* @__PURE__ */ new Date()).toISOString(),
          rejection_reason: body.reason || null
        }).eq("id", revId).eq("status", "PENDING_APPROVAL").select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!updated) throw new AppError("NOT_FOUND");
        res.json({ ok: true, revision: updated });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/shipping-providers",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("shipping_providers").select("*").order("name_en", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, providers: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/shipping-providers",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(shippingProviderCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("shipping_providers").insert({
          code: body.code.toUpperCase(),
          name_en: body.nameEn,
          name_km: body.nameKm,
          phone: body.phone || null,
          email: body.email || null,
          notes: body.notes || null,
          is_active: body.isActive
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, provider: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/purchase-shipments",
    requireAuthAndPermission("purchases.view"),
    async (req, res, next) => {
      try {
        const poId = typeof req.query.purchaseOrderId === "string" ? req.query.purchaseOrderId : null;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient.from("purchase_shipments").select("*, shipping_providers(code, name_en, name_km), purchase_orders(po_number), shipping_payments(*)").order("created_at", { ascending: false });
        if (poId) {
          query = query.eq("purchase_order_id", requireUuid(poId));
        }
        const { data, error } = await query.limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, shipments: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-shipments",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(purchaseShipmentCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: totalChargeUsd } = toUsdAndKhr(body.totalCharge, body.currencyCode, fxRateUsdToKhr);
        const split = computeShippingResponsibility({
          totalChargeUsd,
          responsibility: body.responsibility,
          shopSharePct: body.shopSharePct,
          shopShareUsd: body.shopShareUsd
        });
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_shipments").insert({
          purchase_order_id: body.purchaseOrderId,
          shipping_provider_id: body.shippingProviderId,
          tracking_number: body.trackingNumber || null,
          expected_arrival_date: body.expectedArrivalDate || null,
          delivery_status: body.deliveryStatus,
          currency_code: body.currencyCode,
          fx_rate_snapshot: fxRateUsdToKhr,
          total_charge_original: body.totalCharge,
          total_charge_usd: totalChargeUsd,
          responsibility: body.responsibility,
          shop_share_pct: split.shopSharePct,
          shop_share_usd: split.shopShareUsd,
          supplier_share_usd: split.supplierShareUsd,
          allocation_method: body.allocationMethod,
          notes: body.notes || null,
          created_by: req.auth.profile.id
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_SHIPMENT_CREATED",
          module: "purchasing",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, shipment: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/purchase-shipments/:id",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(shipmentStatusUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_shipments").update({
          delivery_status: body.deliveryStatus,
          tracking_number: body.trackingNumber ?? void 0,
          expected_arrival_date: body.expectedArrivalDate ?? void 0,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", id).select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({ ok: true, shipment: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-shipments/:id/payments",
    requireAuthAndPermission(),
    async (req, res, next) => {
      try {
        if (!canDisburseSupplierPayment(req.auth.effectivePermissions)) {
          throw new AppError("AUTH_FORBIDDEN", {
            messages: {
              en: "Shipping disbursements require payments.supplier.create or approval authority.",
              km: "\u1780\u17B6\u179A\u1791\u17BC\u1791\u17B6\u178F\u17CB\u1790\u17D2\u179B\u17C3\u178A\u17B9\u1780\u1787\u1789\u17D2\u1787\u17BC\u1793 \u178F\u1798\u17D2\u179A\u17BC\u179C\u17B1\u17D2\u1799\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7 payments.supplier.create \u17AC\u179F\u17B7\u1791\u17D2\u1792\u17B7\u17A2\u1793\u17BB\u1798\u17D0\u178F\u17D4"
            }
          });
        }
        const shipmentId = requireUuid(req.params.id);
        const body = parseWithAppError(shippingPaymentCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: amountUsd } = toUsdAndKhr(body.amount, body.currencyCode, fxRateUsdToKhr);
        const adminClient = createServerAdminSupabaseClient();
        const { data: shipment } = await adminClient.from("purchase_shipments").select("*").eq("id", shipmentId).maybeSingle();
        if (!shipment) throw new AppError("NOT_FOUND");
        const remainingUsd = round42(Number(shipment.shop_share_usd) - Number(shipment.paid_usd));
        if (amountUsd > remainingUsd + 1e-3) {
          throw new AppError("VALIDATION_FAILED", {
            details: {
              amount: [`Payment exceeds remaining shop shipping balance ($${remainingUsd.toFixed(2)}).`]
            }
          });
        }
        const payNo = await allocateDocumentNumber("SUPPLIER_PAYMENT", "SHIPPAY");
        const { data: payment, error: payErr } = await adminClient.from("shipping_payments").insert({
          shipment_id: shipmentId,
          payment_number: payNo,
          currency_code: body.currencyCode,
          fx_rate_snapshot: fxRateUsdToKhr,
          amount_original: body.amount,
          amount_usd: amountUsd,
          payment_method: body.paymentMethod,
          reference_no: body.referenceNo || null,
          notes: body.notes || null,
          created_by: req.auth.profile.id
        }).select("*").single();
        if (payErr) throw mapPostgresError(payErr);
        const newPaid = round42(Number(shipment.paid_usd) + amountUsd);
        await adminClient.from("purchase_shipments").update({ paid_usd: newPaid, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", shipmentId);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "SHIPPING_PAYMENT_RECORDED",
          module: "purchasing",
          recordId: payment.id,
          afterValue: { payment, paidUsd: newPaid }
        });
        res.status(201).json({ ok: true, payment, paidUsd: newPaid });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/purchase-additional-charges",
    requireAuthAndPermission("purchases.view"),
    async (req, res, next) => {
      try {
        const poId = typeof req.query.purchaseOrderId === "string" ? req.query.purchaseOrderId : null;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient.from("purchase_additional_charges").select("*, purchase_orders(po_number)").order("created_at", { ascending: false });
        if (poId) {
          query = query.eq("purchase_order_id", requireUuid(poId));
        }
        const { data, error } = await query.limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, charges: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-additional-charges",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(additionalChargeCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const { usd: amountUsd } = toUsdAndKhr(body.amount, body.currencyCode, fxRateUsdToKhr);
        const dedupeKey = `${body.chargeType}:${body.description.trim().toLowerCase()}:${amountUsd.toFixed(4)}`;
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_additional_charges").insert({
          purchase_order_id: body.purchaseOrderId,
          charge_type: body.chargeType,
          description: body.description,
          currency_code: body.currencyCode,
          fx_rate_snapshot: fxRateUsdToKhr,
          amount_original: body.amount,
          amount_usd: amountUsd,
          include_in_inventory_cost: body.includeInInventoryCost,
          allocation_method: body.allocationMethod,
          dedupe_key: dedupeKey,
          created_by: req.auth.profile.id
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "ADDITIONAL_CHARGE_CREATED",
          module: "purchasing",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, charge: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/purchase-receipts",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: receipts, error }, { data: items }, { data: allocations }] = await Promise.all([
          adminClient.from("purchase_receipts").select("*, purchase_orders(po_number, supplier_id, suppliers(name_en, name_km)), receiver:user_profiles!purchase_receipts_received_by_fkey(email, full_name_en)").order("created_at", { ascending: false }).limit(100),
          adminClient.from("purchase_receipt_items").select("*, product_variants(sku, products(name_en, name_km)), warehouse_locations(location_code)"),
          adminClient.from("landed_cost_allocations").select("*")
        ]);
        if (error) throw mapPostgresError(error);
        const itemsByReceipt = /* @__PURE__ */ new Map();
        for (const it of items ?? []) {
          const list = itemsByReceipt.get(it.receipt_id) ?? [];
          list.push(it);
          itemsByReceipt.set(it.receipt_id, list);
        }
        const allocByReceipt = /* @__PURE__ */ new Map();
        for (const al of allocations ?? []) {
          const list = allocByReceipt.get(al.receipt_id) ?? [];
          list.push(al);
          allocByReceipt.set(al.receipt_id, list);
        }
        res.json({
          ok: true,
          receipts: (receipts ?? []).map((r) => ({
            ...r,
            items: itemsByReceipt.get(r.id) ?? [],
            allocations: allocByReceipt.get(r.id) ?? []
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-receipts",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(purchaseReceiptCreateSchema, req.body);
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const [
          { data: po },
          { data: poItems },
          { data: varianceRulesRaw },
          { data: shipments },
          { data: addCharges }
        ] = await Promise.all([
          adminClient.from("purchase_orders").select("*").eq("id", body.purchaseOrderId).maybeSingle(),
          adminClient.from("purchase_order_items").select("*, product_variants(id, weight_kg_override, products(id, category_id, weight_kg))").eq("purchase_order_id", body.purchaseOrderId),
          adminClient.from("cost_variance_rules").select("*").eq("is_active", true),
          body.shipmentIds.length > 0 ? adminClient.from("purchase_shipments").select("*").in("id", body.shipmentIds).eq("purchase_order_id", body.purchaseOrderId) : Promise.resolve({ data: [] }),
          body.additionalChargeIds.length > 0 ? adminClient.from("purchase_additional_charges").select("*").in("id", body.additionalChargeIds).eq("purchase_order_id", body.purchaseOrderId) : Promise.resolve({ data: [] })
        ]);
        if (!po) throw new AppError("NOT_FOUND");
        if (!["APPROVED", "PARTIALLY_RECEIVED"].includes(po.status)) {
          throw new AppError("VALIDATION_FAILED");
        }
        const poItemMap = new Map((poItems ?? []).map((it) => [it.id, it]));
        const rules = (varianceRulesRaw ?? []).map((r) => ({
          id: r.id,
          nameEn: r.name_en,
          nameKm: r.name_km,
          scopeType: r.scope_type,
          supplierId: r.supplier_id,
          categoryId: r.category_id,
          productId: r.product_id,
          pctThreshold: Number(r.pct_threshold),
          fixedUsdThreshold: Number(r.fixed_usd_threshold),
          priority: Number(r.priority),
          isDefault: Boolean(r.is_default),
          isActive: Boolean(r.is_active)
        }));
        let hasAboveThreshold = false;
        const totalPoOrderedQty = Math.max(
          1,
          (poItems ?? []).reduce((sum, it) => sum + Number(it.ordered_qty_pcs ?? 0), 0)
        );
        const preparedLines = body.items.map((line) => {
          const poItem = poItemMap.get(line.purchaseOrderItemId);
          if (!poItem) throw new AppError("NOT_FOUND");
          const remaining = Number(poItem.ordered_qty_pcs) - Number(poItem.received_qty_pcs);
          if (line.receivedQtyPcs > remaining) {
            throw new AppError("OVER_RECEIVING_FORBIDDEN");
          }
          const pv = poItem.product_variants;
          const unitWeight = Number(pv?.weight_kg_override ?? pv?.products?.weight_kg ?? 0.5);
          const productId = pv?.products?.id ?? "";
          const categoryId = pv?.products?.category_id ?? null;
          const matchedRule = matchCostVarianceRule(
            { supplierId: po.supplier_id, categoryId, productId },
            rules
          );
          const variance = evaluateCostVariance({
            orderedUnitCostUsd: Number(poItem.unit_cost_usd),
            receivedUnitCostUsd: line.receivedUnitCostUsd,
            rule: matchedRule
          });
          if (variance.exceedsThreshold) {
            hasAboveThreshold = true;
          }
          return {
            purchaseOrderItemId: poItem.id,
            variantId: poItem.variant_id,
            locationId: line.locationId,
            receivedQtyPcs: line.receivedQtyPcs,
            poUnitCostUsd: Number(poItem.unit_cost_usd),
            receivedUnitCostUsd: round42(line.receivedUnitCostUsd),
            purchaseValueUsd: round42(line.receivedQtyPcs * line.receivedUnitCostUsd),
            totalWeightKg: round42(line.receivedQtyPcs * unitWeight),
            variance,
            matchedRule,
            allocatedShippingUsd: 0,
            allocatedAdditionalUsd: 0
          };
        });
        const batchQtySum = preparedLines.reduce((sum, l) => sum + l.receivedQtyPcs, 0);
        const partialBatchRatio = Math.min(1, batchQtySum / totalPoOrderedQty);
        const allocationDetails = [];
        const lineInputForAlloc = preparedLines.map((l) => ({
          id: l.purchaseOrderItemId,
          variantId: l.variantId,
          qtyPcs: l.receivedQtyPcs,
          purchaseValueUsd: l.purchaseValueUsd,
          totalWeightKg: l.totalWeightKg
        }));
        for (const sh of shipments ?? []) {
          const remainingShopShare = Math.max(
            0,
            round42(Number(sh.shop_share_usd) - Number(sh.allocated_to_receipts_usd ?? 0))
          );
          if (remainingShopShare <= 0) continue;
          const amountForBatch = batchQtySum >= totalPoOrderedQty ? remainingShopShare : Math.min(remainingShopShare, round42(Number(sh.shop_share_usd) * partialBatchRatio));
          if (amountForBatch <= 0) continue;
          const allocs = allocateCostDeterministically(
            amountForBatch,
            lineInputForAlloc,
            sh.allocation_method
          );
          for (let i = 0; i < preparedLines.length; i += 1) {
            const target = preparedLines[i];
            const alloc = allocs[i];
            if (!target || !alloc) continue;
            target.allocatedShippingUsd = round42(
              target.allocatedShippingUsd + alloc.allocatedUsd
            );
            if (alloc.allocatedUsd > 0) {
              allocationDetails.push({
                sourceType: "SHIPPING",
                sourceId: sh.id,
                variantId: target.variantId,
                allocationMethod: sh.allocation_method,
                allocatedAmountUsd: alloc.allocatedUsd
              });
            }
          }
          await adminClient.from("purchase_shipments").update({
            allocated_to_receipts_usd: round42(Number(sh.allocated_to_receipts_usd ?? 0) + amountForBatch)
          }).eq("id", sh.id);
        }
        for (const ch of addCharges ?? []) {
          if (!ch.include_in_inventory_cost) continue;
          const remainingCharge = Math.max(
            0,
            round42(Number(ch.amount_usd) - Number(ch.allocated_to_receipts_usd ?? 0))
          );
          if (remainingCharge <= 0) continue;
          const amountForBatch = batchQtySum >= totalPoOrderedQty ? remainingCharge : Math.min(remainingCharge, round42(Number(ch.amount_usd) * partialBatchRatio));
          if (amountForBatch <= 0) continue;
          const allocs = allocateCostDeterministically(
            amountForBatch,
            lineInputForAlloc,
            ch.allocation_method
          );
          for (let i = 0; i < preparedLines.length; i += 1) {
            const target = preparedLines[i];
            const alloc = allocs[i];
            if (!target || !alloc) continue;
            target.allocatedAdditionalUsd = round42(
              target.allocatedAdditionalUsd + alloc.allocatedUsd
            );
            if (alloc.allocatedUsd > 0) {
              allocationDetails.push({
                sourceType: "ADDITIONAL_CHARGE",
                sourceId: ch.id,
                variantId: target.variantId,
                allocationMethod: ch.allocation_method,
                allocatedAmountUsd: alloc.allocatedUsd
              });
            }
          }
          await adminClient.from("purchase_additional_charges").update({
            allocated_to_receipts_usd: round42(Number(ch.allocated_to_receipts_usd ?? 0) + amountForBatch)
          }).eq("id", ch.id);
        }
        const receiptNumber = `RCV-${(/* @__PURE__ */ new Date()).getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data: receipt, error: recErr } = await adminClient.from("purchase_receipts").insert({
          receipt_number: receiptNumber,
          purchase_order_id: po.id,
          warehouse_id: warehouseId,
          fx_rate_snapshot: fxRateUsdToKhr,
          status: hasAboveThreshold ? "PENDING_VARIANCE_APPROVAL" : "CONFIRMED",
          has_above_threshold_variance: hasAboveThreshold,
          notes: body.notes || null,
          received_by: req.auth.profile.id
        }).select("*").single();
        if (recErr) throw mapPostgresError(recErr);
        const { error: recItemsErr } = await adminClient.from("purchase_receipt_items").insert(
          preparedLines.map((l) => ({
            receipt_id: receipt.id,
            purchase_order_item_id: l.purchaseOrderItemId,
            variant_id: l.variantId,
            location_id: l.locationId,
            received_qty_pcs: l.receivedQtyPcs,
            po_unit_cost_usd: l.poUnitCostUsd,
            received_unit_cost_usd: l.receivedUnitCostUsd,
            allocated_shipping_usd: l.allocatedShippingUsd,
            allocated_additional_usd: l.allocatedAdditionalUsd,
            landed_unit_cost_usd: round42(
              (l.purchaseValueUsd + l.allocatedShippingUsd + l.allocatedAdditionalUsd) / l.receivedQtyPcs
            ),
            variance_pct: l.variance.diffPct,
            variance_usd: l.variance.diffUsd,
            exceeds_threshold: l.variance.exceedsThreshold,
            applied_rule_snapshot: l.matchedRule
          }))
        );
        if (recItemsErr) throw mapPostgresError(recItemsErr);
        if (allocationDetails.length > 0) {
          await adminClient.from("landed_cost_allocations").insert(
            allocationDetails.map((a) => ({
              receipt_id: receipt.id,
              source_type: a.sourceType,
              source_id: a.sourceId,
              variant_id: a.variantId,
              allocation_method: a.allocationMethod,
              allocated_amount_usd: a.allocatedAmountUsd
            }))
          );
        }
        if (!hasAboveThreshold) {
          await adminClient.from("purchase_receipts").update({ status: "PENDING_VARIANCE_APPROVAL" }).eq("id", receipt.id);
          const { error: confErr } = await adminClient.rpc("confirm_purchase_receipt", {
            p_receipt_id: receipt.id,
            p_actor_user_id: req.auth.profile.id,
            p_is_variance_approval: false
          });
          if (confErr) throw mapPostgresError(confErr);
        }
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: hasAboveThreshold ? "PURCHASE_RECEIPT_VARIANCE_HOLD" : "PURCHASE_RECEIPT_CONFIRMED",
          module: "purchasing",
          recordId: receipt.id,
          afterValue: { receiptNumber, hasAboveThreshold }
        });
        res.status(201).json({ ok: true, receipt, hasAboveThreshold });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-receipts/:id/approve-variance",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        await assertNoActiveModeALock();
        const receiptId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc("confirm_purchase_receipt", {
          p_receipt_id: receiptId,
          p_actor_user_id: req.auth.profile.id,
          p_is_variance_approval: true
        });
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_RECEIPT_VARIANCE_APPROVED",
          module: "purchasing",
          recordId: receiptId,
          afterValue: data
        });
        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-receipts/:id/reject-variance",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const receiptId = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("purchase_receipts").update({
          status: "REJECTED",
          approved_by: req.auth.profile.id,
          approved_at: (/* @__PURE__ */ new Date()).toISOString()
        }).eq("id", receiptId).eq("status", "PENDING_VARIANCE_APPROVAL").select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({ ok: true, receipt: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/wac-history",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("variant_wac_history").select("*, product_variants(sku, products(name_en, name_km)), purchase_receipts(receipt_number)").order("created_at", { ascending: false }).limit(120);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, history: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/post-cost-adjustments",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("post_receipt_cost_adjustments").select("*, product_variants(sku, products(name_en, name_km)), requester:user_profiles!post_receipt_cost_adjustments_requested_by_fkey(email)").order("created_at", { ascending: false }).limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, adjustments: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/post-cost-adjustments",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(postCostAdjustmentCreateSchema, req.body);
        const { warehouseId } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const { data: recItem } = await adminClient.from("purchase_receipt_items").select("*, purchase_receipts!inner(status, warehouse_id)").eq("id", body.receiptItemId).maybeSingle();
        if (!recItem) throw new AppError("NOT_FOUND");
        if (recItem.purchase_receipts.status !== "CONFIRMED") {
          throw new AppError("VALIDATION_FAILED");
        }
        const { data: balances } = await adminClient.from("inventory_balances").select("quantity_pcs").eq("variant_id", recItem.variant_id).eq("warehouse_id", warehouseId).eq("stock_condition", "AVAILABLE");
        const remainingQty = (balances ?? []).reduce((s, b) => s + Number(b.quantity_pcs ?? 0), 0);
        const impact = computePostReceiptAdjustmentImpact({
          receivedQtyPcs: Number(recItem.received_qty_pcs),
          currentRemainingQtyPcs: remainingQty,
          oldUnitCostUsd: Number(recItem.received_unit_cost_usd),
          newUnitCostUsd: body.newUnitCostUsd
        });
        const adjNum = `CADJ-${(/* @__PURE__ */ new Date()).getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data, error } = await adminClient.from("post_receipt_cost_adjustments").insert({
          adjustment_number: adjNum,
          receipt_item_id: recItem.id,
          variant_id: recItem.variant_id,
          old_unit_cost_usd: Number(recItem.received_unit_cost_usd),
          new_unit_cost_usd: round42(body.newUnitCostUsd),
          received_qty_pcs: Number(recItem.received_qty_pcs),
          remaining_qty_snapshot_pcs: impact.effectiveRemainingQtyPcs,
          remaining_inventory_impact_usd: impact.remainingInventoryImpactUsd,
          sold_cogs_impact_usd: impact.soldCogsImpactUsd,
          reason: body.reason,
          requested_by: req.auth.profile.id
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "POST_COST_ADJUSTMENT_REQUESTED",
          module: "purchasing",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, adjustment: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/post-cost-adjustments/:id/approve",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.rpc("approve_post_receipt_cost_adjustment", {
          p_adjustment_id: id,
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "POST_COST_ADJUSTMENT_APPROVED",
          module: "purchasing",
          recordId: id,
          afterValue: data
        });
        res.json({ ok: true, result: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/post-cost-adjustments/:id/reject",
    requireAuthAndPermission("purchases.approve"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(poDecisionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("post_receipt_cost_adjustments").update({
          status: "REJECTED",
          approved_by: req.auth.profile.id,
          approved_at: (/* @__PURE__ */ new Date()).toISOString(),
          rejection_reason: body.reason || null
        }).eq("id", id).eq("status", "PENDING_APPROVAL").select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({ ok: true, adjustment: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/purchase-returns",
    requireAuthAndPermission("purchases.view"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: returns, error }, { data: items }] = await Promise.all([
          adminClient.from("purchase_returns").select("*, purchase_orders(po_number), purchase_receipts(receipt_number), suppliers(name_en, name_km)").order("created_at", { ascending: false }).limit(100),
          adminClient.from("purchase_return_items").select("*, product_variants(sku, products(name_en, name_km)), warehouse_locations(location_code)")
        ]);
        if (error) throw mapPostgresError(error);
        const itemsByReturn = /* @__PURE__ */ new Map();
        for (const it of items ?? []) {
          const list = itemsByReturn.get(it.purchase_return_id) ?? [];
          list.push(it);
          itemsByReturn.set(it.purchase_return_id, list);
        }
        res.json({
          ok: true,
          returns: (returns ?? []).map((r) => ({
            ...r,
            items: itemsByReturn.get(r.id) ?? []
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/purchase-returns",
    requireAuthAndPermission("purchases.create"),
    async (req, res, next) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(purchaseReturnCreateSchema, req.body);
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const returnNumber = await allocateDocumentNumber("PURCHASE_RETURN", "PR");
        const adminClient = createServerAdminSupabaseClient();
        const { data: returnId, error } = await adminClient.rpc("create_purchase_return_atomic", {
          p_return_number: returnNumber,
          p_receipt_id: body.receiptId,
          p_reason: body.reason,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_items: body.items,
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writePurchasingAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          action: "PURCHASE_RETURN_CREATED",
          module: "purchasing",
          recordId: returnId,
          afterValue: { returnNumber, receiptId: body.receiptId, items: body.items }
        });
        res.status(201).json({ ok: true, returnId, returnNumber });
      } catch (err) {
        next(err);
      }
    }
  );
  return router;
}

// src/modules/reports/routes.ts
import { Router as Router7 } from "express";
function parseReportFilters(query) {
  const optStr = (v) => typeof v === "string" && v.trim() ? v.trim() : null;
  const optUuid = (v) => {
    const s = optStr(v);
    return s ? requireUuid(s) : null;
  };
  return {
    from: optStr(query.from),
    to: optStr(query.to),
    productId: optUuid(query.productId),
    categoryId: optUuid(query.categoryId),
    variantId: optUuid(query.variantId),
    customerId: optUuid(query.customerId),
    supplierId: optUuid(query.supplierId),
    staffId: optUuid(query.staffId),
    status: optStr(query.status)
  };
}
function inDateRange(dt, from, to) {
  if (!dt) return true;
  const d = dt.slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}
var VALID_REPORT_TYPES = /* @__PURE__ */ new Set([
  "sales",
  "purchases",
  "stock",
  "expenses",
  "profit-loss",
  "gross-profit",
  "customer-debt",
  "supplier-debt"
]);
async function generateReportPayload(reportType, filters) {
  const adminClient = createServerAdminSupabaseClient();
  const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizeDateRangeFilter(
    filters.from,
    filters.to
  );
  const [
    products,
    variants,
    categories,
    customers,
    suppliers,
    users
  ] = await Promise.all([
    fetchAllPaginated(
      (from, to) => adminClient.from("products").select("id, sku, name_en, name_km, category_id").order("id", { ascending: true }).range(from, to)
    ),
    fetchAllPaginated(
      (from, to) => adminClient.from("product_variants").select("id, product_id, sku, color_id, size_id").order("id", { ascending: true }).range(from, to)
    ),
    fetchAllPaginated(
      (from, to) => adminClient.from("categories").select("id, name_en, name_km").order("id", { ascending: true }).range(from, to)
    ),
    fetchAllPaginated(
      (from, to) => adminClient.from("customers").select("id, customer_code, name_en, name_km, phone, credit_limit_usd, outstanding_balance_usd").order("id", { ascending: true }).range(from, to)
    ),
    fetchAllPaginated(
      (from, to) => adminClient.from("suppliers").select("id, code, name_en, name_km, phone, payment_terms_days").order("id", { ascending: true }).range(from, to)
    ),
    fetchAllPaginated(
      (from, to) => adminClient.from("user_profiles").select("id, full_name_en, full_name_km, email").order("id", { ascending: true }).range(from, to)
    )
  ]);
  const productById = new Map(products.map((p) => [p.id, p]));
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  const customerById = new Map(customers.map((c) => [c.id, c]));
  const supplierById = new Map(suppliers.map((s) => [s.id, s]));
  const userById = new Map(users.map((u) => [u.id, u]));
  const matchesProductHierarchy = (variantId) => {
    if (!filters.variantId && !filters.productId && !filters.categoryId) return true;
    if (!variantId) return false;
    if (filters.variantId && variantId !== filters.variantId) return false;
    const v = variantById.get(variantId);
    if (!v) return false;
    if (filters.productId && v.product_id !== filters.productId) return false;
    if (filters.categoryId) {
      const prod = productById.get(v.product_id);
      if (!prod || prod.category_id !== filters.categoryId) return false;
    }
    return true;
  };
  if (reportType === "sales") {
    const sales = await fetchAllPaginated((from, to) => {
      let q = adminClient.from("sales").select("*").order("created_at", { ascending: false }).order("id", { ascending: false });
      if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
      if (filters.customerId) q = q.eq("customer_id", filters.customerId);
      if (filters.staffId) q = q.eq("seller_id", filters.staffId);
      if (filters.status) q = q.eq("status", filters.status);
      return q.range(from, to);
    });
    const saleItems2 = await fetchInChunks(
      sales.map((s) => s.id),
      (ids) => adminClient.from("sale_items").select("sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot").in("sale_id", ids)
    );
    const itemsBySale = /* @__PURE__ */ new Map();
    for (const it of saleItems2) {
      const list = itemsBySale.get(it.sale_id) ?? [];
      list.push(it);
      itemsBySale.set(it.sale_id, list);
    }
    const rows2 = sales.filter((s) => {
      if (!filters.productId && !filters.categoryId && !filters.variantId) return true;
      const its = itemsBySale.get(s.id) ?? [];
      return its.some((it) => matchesProductHierarchy(it.variant_id));
    }).map((s) => {
      const cust = s.customer_id ? customerById.get(s.customer_id) : null;
      const staff = s.seller_id ? userById.get(s.seller_id) : null;
      const its = itemsBySale.get(s.id) ?? [];
      const cogsUsd = round4(
        its.reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0)
      );
      return {
        date: s.created_at.slice(0, 10),
        invoiceNumber: s.invoice_number,
        customer: cust ? `${cust.customer_code} - ${cust.name_en}` : "Walk-in",
        staff: staff?.full_name_en ?? s.seller_name_snapshot ?? "\u2014",
        status: s.status,
        currency: s.currency_code,
        totalUsd: Number(s.total_usd ?? 0),
        paidUsd: Number(s.paid_usd ?? 0),
        outstandingUsd: Number(s.outstanding_usd ?? 0),
        cogsUsd,
        grossProfitUsd: round4(Number(s.total_usd ?? 0) - cogsUsd)
      };
    });
    const columns2 = [
      { key: "date", header: "Date", format: "date", width: 14 },
      { key: "invoiceNumber", header: "Invoice #", width: 18 },
      { key: "customer", header: "Customer", width: 26 },
      { key: "staff", header: "Staff", width: 22 },
      { key: "status", header: "Status", width: 14 },
      { key: "currency", header: "Currency", width: 10 },
      { key: "totalUsd", header: "Total (USD)", format: "currency_usd", width: 15 },
      { key: "paidUsd", header: "Paid (USD)", format: "currency_usd", width: 15 },
      { key: "outstandingUsd", header: "Debt (USD)", format: "currency_usd", width: 15 },
      { key: "cogsUsd", header: "COGS (USD)", format: "currency_usd", width: 15 },
      { key: "grossProfitUsd", header: "Gross Profit (USD)", format: "currency_usd", width: 18 }
    ];
    return {
      reportType,
      titleEn: "Sales Report",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u179B\u1780\u17CB",
      columns: columns2,
      rows: rows2,
      summary: {
        invoiceCount: rows2.length,
        totalSalesUsd: round4(rows2.filter((r) => r.status !== "VOIDED").reduce((s, r) => s + r.totalUsd, 0)),
        totalPaidUsd: round4(rows2.filter((r) => r.status !== "VOIDED").reduce((s, r) => s + r.paidUsd, 0)),
        totalOutstandingUsd: round4(rows2.filter((r) => r.status !== "VOIDED").reduce((s, r) => s + r.outstandingUsd, 0))
      }
    };
  }
  if (reportType === "purchases") {
    const pos = await fetchAllPaginated((from, to) => {
      let q = adminClient.from("purchase_orders").select("*").order("created_at", { ascending: false }).order("id", { ascending: false });
      if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
      if (filters.supplierId) q = q.eq("supplier_id", filters.supplierId);
      if (filters.staffId) q = q.eq("created_by", filters.staffId);
      if (filters.status) q = q.eq("status", filters.status);
      return q.range(from, to);
    });
    const poItems = await fetchInChunks(
      pos.map((po) => po.id),
      (ids) => adminClient.from("purchase_order_items").select("purchase_order_id, variant_id, ordered_qty_pcs, received_qty_pcs, line_total_usd").in("purchase_order_id", ids)
    );
    const itemsByPo = /* @__PURE__ */ new Map();
    for (const it of poItems) {
      const list = itemsByPo.get(it.purchase_order_id) ?? [];
      list.push(it);
      itemsByPo.set(it.purchase_order_id, list);
    }
    const rows2 = pos.filter((po) => {
      if (!filters.productId && !filters.categoryId && !filters.variantId) return true;
      return (itemsByPo.get(po.id) ?? []).some((it) => matchesProductHierarchy(it.variant_id));
    }).map((po) => {
      const sup = supplierById.get(po.supplier_id);
      const staff = po.created_by ? userById.get(po.created_by) : null;
      const its = itemsByPo.get(po.id) ?? [];
      return {
        date: po.created_at.slice(0, 10),
        poNumber: po.po_number,
        supplier: sup ? `${sup.code} - ${sup.name_en}` : "\u2014",
        staff: staff?.full_name_en ?? "\u2014",
        status: po.status,
        orderedPcs: its.reduce((s, i) => s + Number(i.ordered_qty_pcs ?? 0), 0),
        receivedPcs: its.reduce((s, i) => s + Number(i.received_qty_pcs ?? 0), 0),
        currency: po.currency_code,
        totalUsd: Number(po.subtotal_usd ?? 0)
      };
    });
    const columns2 = [
      { key: "date", header: "Date", format: "date", width: 14 },
      { key: "poNumber", header: "PO #", width: 18 },
      { key: "supplier", header: "Supplier", width: 26 },
      { key: "staff", header: "Created By", width: 20 },
      { key: "status", header: "Status", width: 18 },
      { key: "orderedPcs", header: "Ordered (PCS)", format: "integer", width: 14 },
      { key: "receivedPcs", header: "Received (PCS)", format: "integer", width: 14 },
      { key: "currency", header: "Currency", width: 10 },
      { key: "totalUsd", header: "Total (USD)", format: "currency_usd", width: 16 }
    ];
    return {
      reportType,
      titleEn: "Purchase Report",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u1794\u1789\u17D2\u1787\u17B6\u1791\u17B7\u1789",
      columns: columns2,
      rows: rows2,
      summary: {
        poCount: rows2.length,
        totalOrderedUsd: round4(rows2.filter((r) => r.status !== "CANCELLED").reduce((s, r) => s + r.totalUsd, 0))
      }
    };
  }
  if (reportType === "stock") {
    const [balances, locations] = await Promise.all([
      fetchAllPaginated((from, to) => {
        let q = adminClient.from("inventory_balances").select("*").order("updated_at", { ascending: false }).order("id", { ascending: false });
        if (filters.status) q = q.eq("stock_condition", filters.status);
        return q.range(from, to);
      }),
      fetchAllPaginated(
        (from, to) => adminClient.from("warehouse_locations").select("id, location_code").order("id", { ascending: true }).range(from, to)
      )
    ]);
    const locById = new Map(locations.map((l) => [l.id, l.location_code]));
    const rows2 = balances.filter((b) => matchesProductHierarchy(b.variant_id)).map((b) => {
      const v = variantById.get(b.variant_id);
      const prod = v ? productById.get(v.product_id) : null;
      const cat = prod ? categoryById.get(prod.category_id) : null;
      const qty = Number(b.quantity_pcs ?? 0);
      const wac = Number(b.wac_usd_snapshot ?? 0);
      return {
        sku: v?.sku ?? "\u2014",
        productName: prod ? `${prod.name_en} / ${prod.name_km}` : "\u2014",
        category: cat?.name_en ?? "\u2014",
        location: locById.get(b.location_id) ?? "WH-MAIN",
        condition: b.stock_condition,
        quantityPcs: qty,
        wacUsd: wac,
        valuationUsd: round4(qty * wac)
      };
    });
    const columns2 = [
      { key: "sku", header: "Variant SKU", width: 20 },
      { key: "productName", header: "Product", width: 32 },
      { key: "category", header: "Category", width: 18 },
      { key: "location", header: "Location", width: 14 },
      { key: "condition", header: "Condition", width: 12 },
      { key: "quantityPcs", header: "Qty (PCS)", format: "integer", width: 12 },
      { key: "wacUsd", header: "WAC (USD)", format: "currency_usd", width: 14 },
      { key: "valuationUsd", header: "Valuation (USD)", format: "currency_usd", width: 16 }
    ];
    return {
      reportType,
      titleEn: "Stock Report (WH-MAIN)",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u179F\u17D2\u178F\u17BB\u1780\u1791\u17C6\u1793\u17B7\u1789 (WH-MAIN)",
      columns: columns2,
      rows: rows2,
      summary: {
        totalLines: rows2.length,
        totalPcs: rows2.reduce((s, r) => s + r.quantityPcs, 0),
        totalValuationUsd: round4(rows2.reduce((s, r) => s + r.valuationUsd, 0))
      }
    };
  }
  if (reportType === "expenses") {
    const expenses = await fetchAllPaginated((from, to) => {
      let q = adminClient.from("expenses").select("*, expense_categories(code, name_en, name_km)").order("expense_date", { ascending: false }).order("id", { ascending: false });
      if (fromDate) q = q.gte("expense_date", fromDate);
      if (toDate) q = q.lte("expense_date", toDate);
      if (filters.staffId) q = q.eq("requested_by", filters.staffId);
      if (filters.status) q = q.eq("status", filters.status);
      return q.range(from, to);
    });
    const rows2 = expenses.map((ex) => {
      const catRel = ex.expense_categories;
      const reqUser = userById.get(ex.requested_by);
      return {
        date: ex.expense_date,
        expenseNumber: ex.expense_number,
        category: catRel?.name_en ?? "\u2014",
        title: ex.title_en,
        vendor: ex.vendor_name ?? "\u2014",
        staff: reqUser?.full_name_en ?? "\u2014",
        status: ex.status,
        amountUsd: Number(ex.amount_usd ?? 0),
        paidUsd: Number(ex.paid_usd ?? 0),
        outstandingUsd: Number(ex.outstanding_usd ?? 0)
      };
    });
    const columns2 = [
      { key: "date", header: "Date", format: "date", width: 14 },
      { key: "expenseNumber", header: "Expense #", width: 18 },
      { key: "category", header: "Category", width: 20 },
      { key: "title", header: "Description", width: 28 },
      { key: "vendor", header: "Vendor", width: 20 },
      { key: "staff", header: "Requested By", width: 18 },
      { key: "status", header: "Status", width: 14 },
      { key: "amountUsd", header: "Amount (USD)", format: "currency_usd", width: 15 },
      { key: "paidUsd", header: "Paid (USD)", format: "currency_usd", width: 15 },
      { key: "outstandingUsd", header: "Unpaid (USD)", format: "currency_usd", width: 15 }
    ];
    return {
      reportType,
      titleEn: "Expense Report",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u1785\u17C6\u178E\u17B6\u1799",
      columns: columns2,
      rows: rows2,
      summary: {
        expenseCount: rows2.length,
        totalApprovedUsd: round4(
          rows2.filter((r) => ["APPROVED", "PARTIAL_PAID", "PAID"].includes(r.status)).reduce((s, r) => s + r.amountUsd, 0)
        ),
        totalPaidUsd: round4(rows2.reduce((s, r) => s + r.paidUsd, 0))
      }
    };
  }
  if (reportType === "gross-profit") {
    const validSalesList = await fetchAllPaginated((from, to) => {
      let q = adminClient.from("sales").select("id, status, customer_id, seller_id, created_at").neq("status", "VOIDED").order("created_at", { ascending: true }).order("id", { ascending: true });
      if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
      if (filters.customerId) q = q.eq("customer_id", filters.customerId);
      if (filters.staffId) q = q.eq("seller_id", filters.staffId);
      return q.range(from, to);
    });
    const saleItems2 = await fetchInChunks(
      validSalesList.map((s) => s.id),
      (ids) => adminClient.from("sale_items").select("sale_id, variant_id, quantity_pcs, returned_qty_pcs, line_total_usd, cost_wac_usd_snapshot").in("sale_id", ids)
    );
    const byVariant = /* @__PURE__ */ new Map();
    for (const it of saleItems2) {
      if (!matchesProductHierarchy(it.variant_id)) continue;
      const v = variantById.get(it.variant_id);
      const prod = v ? productById.get(v.product_id) : null;
      const cat = prod ? categoryById.get(prod.category_id) : null;
      const qtySold = Math.max(0, Number(it.quantity_pcs) - Number(it.returned_qty_pcs ?? 0));
      const unitRev = Number(it.quantity_pcs) > 0 ? Number(it.line_total_usd) / Number(it.quantity_pcs) : 0;
      const rev = round4(qtySold * unitRev);
      const cogs = round4(qtySold * Number(it.cost_wac_usd_snapshot ?? 0));
      const cur = byVariant.get(it.variant_id) ?? {
        sku: v?.sku ?? "\u2014",
        productName: prod ? `${prod.name_en} / ${prod.name_km}` : "\u2014",
        category: cat?.name_en ?? "\u2014",
        netQty: 0,
        revenueUsd: 0,
        cogsUsd: 0
      };
      cur.netQty += qtySold;
      cur.revenueUsd = round4(cur.revenueUsd + rev);
      cur.cogsUsd = round4(cur.cogsUsd + cogs);
      byVariant.set(it.variant_id, cur);
    }
    const rows2 = Array.from(byVariant.values()).map((r) => {
      const gp = round4(r.revenueUsd - r.cogsUsd);
      const marginPct = r.revenueUsd > 0 ? round4(gp / r.revenueUsd * 100) : 0;
      return {
        sku: r.sku,
        productName: r.productName,
        category: r.category,
        netQtyPcs: r.netQty,
        revenueUsd: r.revenueUsd,
        cogsUsd: r.cogsUsd,
        grossProfitUsd: gp,
        marginPct
      };
    });
    const columns2 = [
      { key: "sku", header: "Variant SKU", width: 20 },
      { key: "productName", header: "Product", width: 32 },
      { key: "category", header: "Category", width: 18 },
      { key: "netQtyPcs", header: "Net Sold (PCS)", format: "integer", width: 15 },
      { key: "revenueUsd", header: "Net Revenue (USD)", format: "currency_usd", width: 18 },
      { key: "cogsUsd", header: "COGS (USD)", format: "currency_usd", width: 15 },
      { key: "grossProfitUsd", header: "Gross Profit (USD)", format: "currency_usd", width: 18 },
      { key: "marginPct", header: "Margin (%)", format: "percent", width: 12 }
    ];
    return {
      reportType,
      titleEn: "Gross Profit Report",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1785\u17C6\u178E\u17C1\u1789\u178A\u17BB\u179B (Gross Profit)",
      columns: columns2,
      rows: rows2,
      summary: {
        totalRevenueUsd: round4(rows2.reduce((s, r) => s + r.revenueUsd, 0)),
        totalCogsUsd: round4(rows2.reduce((s, r) => s + r.cogsUsd, 0)),
        totalGrossProfitUsd: round4(rows2.reduce((s, r) => s + r.grossProfitUsd, 0))
      }
    };
  }
  if (reportType === "customer-debt") {
    const openSales = await fetchAllPaginated((from, to) => {
      let q = adminClient.from("sales").select("id, invoice_number, customer_id, status, total_usd, paid_usd, outstanding_usd, created_at").in("status", ["PARTIAL_PAID", "UNPAID"]).gt("outstanding_usd", 0).order("created_at", { ascending: true }).order("id", { ascending: true });
      if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
      if (filters.customerId) q = q.eq("customer_id", filters.customerId);
      return q.range(from, to);
    });
    const salesByCust = /* @__PURE__ */ new Map();
    for (const s of openSales) {
      if (!s.customer_id) continue;
      const list = salesByCust.get(s.customer_id) ?? [];
      list.push(s);
      salesByCust.set(s.customer_id, list);
    }
    const rows2 = customers.filter((c) => !filters.customerId ? true : c.id === filters.customerId).map((c) => {
      const list = salesByCust.get(c.id) ?? [];
      const aging = computeDebtAgingBuckets(
        list.map((inv) => ({ outstandingUsd: Number(inv.outstanding_usd ?? 0), createdAt: inv.created_at }))
      );
      return {
        customerCode: c.customer_code,
        customerName: `${c.name_en} / ${c.name_km}`,
        phone: c.phone ?? "\u2014",
        creditLimitUsd: Number(c.credit_limit_usd ?? 0),
        bucket0To30Usd: aging.bucket0To30Usd,
        bucket31To60Usd: aging.bucket31To60Usd,
        bucket61To90Usd: aging.bucket61To90Usd,
        bucketOver90Usd: aging.bucketOver90Usd,
        totalOutstandingUsd: Number(c.outstanding_balance_usd ?? 0)
      };
    }).filter((r) => r.totalOutstandingUsd > 0 || filters.customerId === null);
    const columns2 = [
      { key: "customerCode", header: "Code", width: 14 },
      { key: "customerName", header: "Customer", width: 30 },
      { key: "phone", header: "Phone", width: 16 },
      { key: "creditLimitUsd", header: "Credit Limit", format: "currency_usd", width: 15 },
      { key: "bucket0To30Usd", header: "0-30 Days", format: "currency_usd", width: 14 },
      { key: "bucket31To60Usd", header: "31-60 Days", format: "currency_usd", width: 14 },
      { key: "bucket61To90Usd", header: "61-90 Days", format: "currency_usd", width: 14 },
      { key: "bucketOver90Usd", header: "90+ Days", format: "currency_usd", width: 14 },
      { key: "totalOutstandingUsd", header: "Total Debt (USD)", format: "currency_usd", width: 16 }
    ];
    return {
      reportType,
      titleEn: "Customer Debt & Aging Report",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u1794\u17C6\u178E\u17BB\u179B\u17A2\u178F\u17B7\u1790\u17B7\u1787\u1793",
      columns: columns2,
      rows: rows2,
      summary: {
        totalDebtUsd: round4(rows2.reduce((s, r) => s + r.totalOutstandingUsd, 0))
      }
    };
  }
  if (reportType === "supplier-debt") {
    const [pos, receipts] = await Promise.all([
      fetchAllPaginated((from, to) => {
        let q = adminClient.from("purchase_orders").select("id, supplier_id").order("id", { ascending: true });
        if (filters.supplierId) q = q.eq("supplier_id", filters.supplierId);
        return q.range(from, to);
      }),
      fetchAllPaginated(
        (from, to) => adminClient.from("purchase_receipts").select("id, purchase_order_id, status, confirmed_at, created_at").eq("status", "CONFIRMED").order("id", { ascending: true }).range(from, to)
      )
    ]);
    const poSupMap = new Map(pos.map((p) => [p.id, p.supplier_id]));
    const filteredReceipts = receipts.filter((rec) => {
      if (!inDateRange(rec.confirmed_at ?? rec.created_at, filters.from, filters.to)) return false;
      const supId = poSupMap.get(rec.purchase_order_id);
      if (!supId) return false;
      return !filters.supplierId || supId === filters.supplierId;
    });
    const receiptIds = filteredReceipts.map((r) => r.id);
    const [receiptItems, purchaseReturns, allocs] = await Promise.all([
      fetchInChunks(
        receiptIds,
        (ids) => adminClient.from("purchase_receipt_items").select("id, receipt_id, received_qty_pcs, received_unit_cost_usd").in("receipt_id", ids)
      ),
      fetchInChunks(
        receiptIds,
        (ids) => adminClient.from("purchase_returns").select("receipt_id, total_payable_reduction_usd").in("receipt_id", ids)
      ),
      fetchInChunks(
        receiptIds,
        (ids) => adminClient.from("payment_allocations").select("purchase_receipt_id, allocated_usd, is_reversed").in("purchase_receipt_id", ids).eq("is_reversed", false)
      )
    ]);
    const costAdjs = await fetchInChunks(
      receiptItems.map((ri) => ri.id),
      (ids) => adminClient.from("post_receipt_cost_adjustments").select("receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd").eq("status", "APPROVED").in("receipt_item_id", ids)
    );
    const itemRecMap = /* @__PURE__ */ new Map();
    const baseByRec = /* @__PURE__ */ new Map();
    for (const ri of receiptItems) {
      itemRecMap.set(ri.id, ri.receipt_id);
      baseByRec.set(
        ri.receipt_id,
        round4((baseByRec.get(ri.receipt_id) ?? 0) + Number(ri.received_qty_pcs) * Number(ri.received_unit_cost_usd))
      );
    }
    const adjByRec = /* @__PURE__ */ new Map();
    for (const ca of costAdjs) {
      const rId = itemRecMap.get(ca.receipt_item_id);
      if (!rId) continue;
      adjByRec.set(
        rId,
        round4((adjByRec.get(rId) ?? 0) + Number(ca.received_qty_pcs) * (Number(ca.new_unit_cost_usd) - Number(ca.old_unit_cost_usd)))
      );
    }
    const retByRec = /* @__PURE__ */ new Map();
    for (const pr of purchaseReturns) {
      retByRec.set(pr.receipt_id, round4((retByRec.get(pr.receipt_id) ?? 0) + Number(pr.total_payable_reduction_usd ?? 0)));
    }
    const paidByRec = /* @__PURE__ */ new Map();
    for (const al of allocs) {
      if (!al.purchase_receipt_id) continue;
      paidByRec.set(al.purchase_receipt_id, round4((paidByRec.get(al.purchase_receipt_id) ?? 0) + Number(al.allocated_usd ?? 0)));
    }
    const totalsBySup = /* @__PURE__ */ new Map();
    for (const rec of filteredReceipts) {
      const supId = poSupMap.get(rec.purchase_order_id);
      if (!supId) continue;
      const total = round4(Math.max(0, (baseByRec.get(rec.id) ?? 0) + (adjByRec.get(rec.id) ?? 0) - (retByRec.get(rec.id) ?? 0)));
      const paid = paidByRec.get(rec.id) ?? 0;
      const out = round4(Math.max(0, total - paid));
      const cur = totalsBySup.get(supId) ?? { payable: 0, paid: 0, outstanding: 0 };
      totalsBySup.set(supId, {
        payable: round4(cur.payable + total),
        paid: round4(cur.paid + paid),
        outstanding: round4(cur.outstanding + out)
      });
    }
    const rows2 = suppliers.filter((s) => !filters.supplierId ? true : s.id === filters.supplierId).map((s) => {
      const t = totalsBySup.get(s.id) ?? { payable: 0, paid: 0, outstanding: 0 };
      return {
        supplierCode: s.code,
        supplierName: `${s.name_en} / ${s.name_km}`,
        phone: s.phone ?? "\u2014",
        paymentTermsDays: s.payment_terms_days,
        totalPayableUsd: t.payable,
        totalPaidUsd: t.paid,
        outstandingUsd: t.outstanding
      };
    });
    const columns2 = [
      { key: "supplierCode", header: "Code", width: 14 },
      { key: "supplierName", header: "Supplier", width: 30 },
      { key: "phone", header: "Phone", width: 16 },
      { key: "paymentTermsDays", header: "Terms (Days)", format: "integer", width: 14 },
      { key: "totalPayableUsd", header: "Total Payable (USD)", format: "currency_usd", width: 18 },
      { key: "totalPaidUsd", header: "Total Paid (USD)", format: "currency_usd", width: 16 },
      { key: "outstandingUsd", header: "Outstanding Debt (USD)", format: "currency_usd", width: 20 }
    ];
    return {
      reportType,
      titleEn: "Supplier Debt & Payables Report",
      titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u1794\u17C6\u178E\u17BB\u179B\u17A2\u17D2\u1793\u1780\u1795\u17D2\u1782\u178F\u17CB\u1795\u17D2\u1782\u1784\u17CB",
      columns: columns2,
      rows: rows2,
      summary: {
        totalOutstandingUsd: round4(rows2.reduce((s, r) => s + r.outstandingUsd, 0))
      }
    };
  }
  const [
    activeSales,
    activeReturns,
    activeAdjs,
    approvedExpenses,
    journalLines
  ] = await Promise.all([
    fetchAllPaginated((from, to) => {
      let q = adminClient.from("sales").select("id, status, total_usd, created_at").neq("status", "VOIDED").order("created_at", { ascending: true }).order("id", { ascending: true });
      if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient.from("sales_returns").select("id, total_refund_usd, total_debt_reduction_usd, created_at").order("created_at", { ascending: true }).order("id", { ascending: true });
      if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient.from("post_receipt_cost_adjustments").select("id, remaining_inventory_impact_usd, sold_cogs_impact_usd, approved_at").eq("status", "APPROVED").order("approved_at", { ascending: true }).order("id", { ascending: true });
      if (fromIsoStart) q = q.gte("approved_at", fromIsoStart);
      if (toIsoEnd) q = q.lte("approved_at", toIsoEnd);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient.from("expenses").select("id, amount_usd, expense_date").in("status", ["APPROVED", "PARTIAL_PAID", "PAID"]).order("expense_date", { ascending: true }).order("id", { ascending: true });
      if (fromDate) q = q.gte("expense_date", fromDate);
      if (toDate) q = q.lte("expense_date", toDate);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient.from("journal_lines").select("id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date)").in("account_code", ["6010", "6020", "6030"]).order("id", { ascending: true });
      if (fromDate) q = q.gte("journal_entries.entry_date", fromDate);
      if (toDate) q = q.lte("journal_entries.entry_date", toDate);
      return q.range(from, to);
    })
  ]);
  const [saleItems, salesReturnItems] = await Promise.all([
    fetchInChunks(
      activeSales.map((s) => s.id),
      (ids) => adminClient.from("sale_items").select("sale_id, quantity_pcs, cost_wac_usd_snapshot").in("sale_id", ids)
    ),
    fetchInChunks(
      activeReturns.map((sr) => sr.id),
      (ids) => adminClient.from("sales_return_items").select("sales_return_id, quantity_pcs, original_cost_wac_usd_snapshot").in("sales_return_id", ids)
    )
  ]);
  const grossSalesUsd = activeSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0);
  const historicalSalesCogsUsd = saleItems.reduce(
    (sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0),
    0
  );
  const salesReturnsUsd = activeReturns.reduce(
    (sum, sr) => sum + Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0),
    0
  );
  const salesReturnCostRestoredUsd = salesReturnItems.reduce(
    (sum, sri) => sum + Number(sri.quantity_pcs) * Number(sri.original_cost_wac_usd_snapshot ?? 0),
    0
  );
  const postReceiptSoldCogsAdjustmentUsd = activeAdjs.reduce((s, a) => s + Number(a.sold_cogs_impact_usd ?? 0), 0);
  const postReceiptRemainingInventoryAdjustmentUsd = activeAdjs.reduce(
    (s, a) => s + Number(a.remaining_inventory_impact_usd ?? 0),
    0
  );
  const operatingExpensesUsd = approvedExpenses.reduce(
    (sum, ex) => sum + Number(ex.amount_usd ?? 0),
    0
  );
  let inventoryLossExpenseUsd = 0;
  let shippingExpenseUsd = 0;
  for (const jl of journalLines) {
    const net = Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
    if (jl.account_code === "6010" || jl.account_code === "6020") inventoryLossExpenseUsd += net;
    if (jl.account_code === "6030") shippingExpenseUsd += net;
  }
  const pnl = computeProfitAndLoss({
    grossSalesUsd,
    salesReturnsUsd,
    historicalSalesCogsUsd,
    salesReturnCostRestoredUsd,
    postReceiptSoldCogsAdjustmentUsd,
    postReceiptRemainingInventoryAdjustmentUsd,
    operatingExpensesUsd,
    inventoryLossExpenseUsd: Math.max(0, inventoryLossExpenseUsd),
    shippingExpenseUsd: Math.max(0, shippingExpenseUsd)
  });
  const rows = [
    { lineItem: "Gross Sales Revenue", amountUsd: pnl.grossSalesUsd },
    { lineItem: "Less: Sales Returns", amountUsd: -pnl.salesReturnsUsd },
    { lineItem: "Net Revenue", amountUsd: pnl.netRevenueUsd },
    { lineItem: "Historical Sales COGS", amountUsd: pnl.historicalCogsUsd },
    { lineItem: "Post-Receipt Sold COGS Adjustment", amountUsd: pnl.soldCogsAdjustmentUsd },
    { lineItem: "Gross Profit", amountUsd: pnl.grossProfitUsd },
    { lineItem: "Operating Expenses", amountUsd: pnl.operatingExpensesUsd },
    { lineItem: "Inventory Loss & Shortage Expense", amountUsd: pnl.inventoryLossExpenseUsd },
    { lineItem: "Non-Inventory Shipping Expense", amountUsd: pnl.shippingExpenseUsd },
    { lineItem: "Net Profit / (Loss)", amountUsd: pnl.netProfitUsd },
    {
      lineItem: "Remaining Inventory Cost Adjustment (Capitalized Asset)",
      amountUsd: pnl.remainingInventoryAdjustmentUsd
    }
  ];
  const columns = [
    { key: "lineItem", header: "Profit & Loss Statement Line", width: 46 },
    { key: "amountUsd", header: "Amount (USD)", format: "currency_usd", width: 20 }
  ];
  return {
    reportType,
    titleEn: "Profit & Loss Statement",
    titleKm: "\u179A\u1794\u17B6\u1799\u1780\u17B6\u179A\u178E\u17CD\u1794\u17D2\u179A\u17B6\u1780\u17CB\u1785\u17C6\u178E\u17C1\u1789 \u1793\u17B7\u1784\u1781\u17B6\u178F (P&L)",
    columns,
    rows,
    summary: pnl
  };
}
function createPhase7ReportsRouter() {
  const router = Router7();
  router.get(
    "/dashboard/layout",
    requireAuthAndPermission("dashboard.view"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: userLayout }, { data: roleLayout }, { data: globalLayout }] = await Promise.all([
          adminClient.from("dashboard_layouts").select("widgets").eq("scope_type", "USER").eq("user_id", auth.userId).maybeSingle(),
          adminClient.from("dashboard_layouts").select("widgets").eq("scope_type", "ROLE").eq("role_id", auth.profile.roleId).maybeSingle(),
          adminClient.from("dashboard_layouts").select("widgets").eq("scope_type", "GLOBAL").maybeSingle()
        ]);
        const raw = userLayout?.widgets ?? roleLayout?.widgets ?? globalLayout?.widgets ?? DEFAULT_DASHBOARD_WIDGETS;
        const source = userLayout ? "USER" : roleLayout ? "ROLE" : "GLOBAL";
        res.json({ ok: true, source, widgets: normalizeDashboardWidgets(raw) });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/dashboard/layout",
    requireAuthAndPermission("dashboard.view"),
    async (req, res, next) => {
      try {
        const auth = req.auth;
        const body = parseWithAppError(dashboardLayoutSaveSchema, req.body);
        const normalized = normalizeDashboardWidgets(body.widgets);
        if (body.scopeType !== "USER" && !auth.effectivePermissions.includes("settings.manage")) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const adminClient = createServerAdminSupabaseClient();
        if (body.scopeType === "GLOBAL") {
          const { data: existing } = await adminClient.from("dashboard_layouts").select("id").eq("scope_type", "GLOBAL").maybeSingle();
          if (existing) {
            await adminClient.from("dashboard_layouts").update({ widgets: normalized, updated_by: auth.userId, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", existing.id);
          } else {
            await adminClient.from("dashboard_layouts").insert({
              scope_type: "GLOBAL",
              widgets: normalized,
              updated_by: auth.userId
            });
          }
        } else if (body.scopeType === "ROLE") {
          if (!body.roleId) {
            throw new AppError("VALIDATION_FAILED", { details: { roleId: ["Role is required"] } });
          }
          const { data: existing } = await adminClient.from("dashboard_layouts").select("id").eq("scope_type", "ROLE").eq("role_id", body.roleId).maybeSingle();
          if (existing) {
            await adminClient.from("dashboard_layouts").update({ widgets: normalized, updated_by: auth.userId, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", existing.id);
          } else {
            await adminClient.from("dashboard_layouts").insert({
              scope_type: "ROLE",
              role_id: body.roleId,
              widgets: normalized,
              updated_by: auth.userId
            });
          }
        } else {
          const targetUserId = body.userId && auth.effectivePermissions.includes("settings.manage") ? body.userId : auth.userId;
          const { data: existing } = await adminClient.from("dashboard_layouts").select("id").eq("scope_type", "USER").eq("user_id", targetUserId).maybeSingle();
          if (existing) {
            await adminClient.from("dashboard_layouts").update({ widgets: normalized, updated_by: auth.userId, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", existing.id);
          } else {
            await adminClient.from("dashboard_layouts").insert({
              scope_type: "USER",
              user_id: targetUserId,
              widgets: normalized,
              updated_by: auth.userId
            });
          }
        }
        res.json({ ok: true, widgets: normalized });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/dashboard/analytics",
    requireAuthAndPermission("dashboard.view"),
    async (req, res, next) => {
      try {
        const perms = new Set(req.auth.effectivePermissions);
        const rawFrom = typeof req.query.from === "string" && req.query.from ? req.query.from : null;
        const rawTo = typeof req.query.to === "string" && req.query.to ? req.query.to : null;
        const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizeDateRangeFilter(rawFrom, rawTo);
        const staffFilter = typeof req.query.staffId === "string" && req.query.staffId ? requireUuid(req.query.staffId) : null;
        const productFilter = typeof req.query.productId === "string" && req.query.productId ? requireUuid(req.query.productId) : null;
        const canSales = perms.has("pos.access") || perms.has("reports.view");
        const canFinance = perms.has("reports.view");
        const canPurchases = perms.has("purchases.view") || perms.has("reports.view");
        const canInventory = perms.has("inventory.view") || perms.has("reports.view");
        const adminClient = createServerAdminSupabaseClient();
        const [
          filteredSales,
          variants,
          products,
          users,
          customers,
          balances,
          approvedExpenses
        ] = await Promise.all([
          canSales ? fetchAllPaginated((fromIdx, toIdx) => {
            let q = adminClient.from("sales").select("id, status, total_usd, paid_usd, outstanding_usd, seller_id, seller_name_snapshot, created_at").neq("status", "VOIDED").order("created_at", { ascending: true }).order("id", { ascending: true });
            if (fromIsoStart) q = q.gte("created_at", fromIsoStart);
            if (toIsoEnd) q = q.lte("created_at", toIsoEnd);
            if (staffFilter) q = q.eq("seller_id", staffFilter);
            return q.range(fromIdx, toIdx);
          }) : Promise.resolve([]),
          canInventory || canSales ? fetchAllPaginated(
            (fromIdx, toIdx) => adminClient.from("product_variants").select("id, product_id, sku").order("id", { ascending: true }).range(fromIdx, toIdx)
          ) : Promise.resolve([]),
          canInventory || canSales ? fetchAllPaginated(
            (fromIdx, toIdx) => adminClient.from("products").select("id, name_en, name_km").order("id", { ascending: true }).range(fromIdx, toIdx)
          ) : Promise.resolve([]),
          fetchAllPaginated(
            (fromIdx, toIdx) => adminClient.from("user_profiles").select("id, full_name_en, full_name_km, email").order("id", { ascending: true }).range(fromIdx, toIdx)
          ),
          canSales ? fetchAllPaginated(
            (fromIdx, toIdx) => adminClient.from("customers").select("id, outstanding_balance_usd").gt("outstanding_balance_usd", 0).order("id", { ascending: true }).range(fromIdx, toIdx)
          ) : Promise.resolve([]),
          canInventory ? fetchAllPaginated(
            (fromIdx, toIdx) => adminClient.from("inventory_balances").select("id, quantity_pcs, wac_usd_snapshot, stock_condition").eq("stock_condition", "AVAILABLE").order("id", { ascending: true }).range(fromIdx, toIdx)
          ) : Promise.resolve([]),
          canFinance ? fetchAllPaginated((fromIdx, toIdx) => {
            let q = adminClient.from("expenses").select("id, amount_usd, expense_date").in("status", ["APPROVED", "PARTIAL_PAID", "PAID"]).order("expense_date", { ascending: true }).order("id", { ascending: true });
            if (fromDate) q = q.gte("expense_date", fromDate);
            if (toDate) q = q.lte("expense_date", toDate);
            return q.range(fromIdx, toIdx);
          }) : Promise.resolve([])
        ]);
        const saleItems = canSales ? await fetchInChunks(
          filteredSales.map((s) => s.id),
          (ids) => adminClient.from("sale_items").select("sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot").in("sale_id", ids)
        ) : [];
        const varById = new Map(variants.map((v) => [v.id, v]));
        const prodById = new Map(products.map((p) => [p.id, p]));
        const userById = new Map(users.map((u) => [u.id, u]));
        const filteredItems = saleItems.filter((it) => {
          if (!productFilter) return true;
          const v = varById.get(it.variant_id);
          return v?.product_id === productFilter;
        });
        const totalSalesUsd = round4(filteredSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0));
        const totalCogsUsd = round4(
          filteredItems.reduce((sum, it) => sum + Number(it.quantity_pcs) * Number(it.cost_wac_usd_snapshot ?? 0), 0)
        );
        const totalExpensesUsd = round4(
          approvedExpenses.reduce((sum, ex) => sum + Number(ex.amount_usd ?? 0), 0)
        );
        const byPeriodMap = /* @__PURE__ */ new Map();
        for (const s of filteredSales) {
          const d = s.created_at.slice(0, 10);
          const cur = byPeriodMap.get(d) ?? { date: d, salesUsd: 0, orders: 0 };
          cur.salesUsd = round4(cur.salesUsd + Number(s.total_usd ?? 0));
          cur.orders += 1;
          byPeriodMap.set(d, cur);
        }
        const byProductMap = /* @__PURE__ */ new Map();
        for (const it of filteredItems) {
          const v = varById.get(it.variant_id);
          const p = v ? prodById.get(v.product_id) : null;
          if (!v || !p) continue;
          const cur = byProductMap.get(p.id) ?? {
            productId: p.id,
            nameEn: p.name_en,
            nameKm: p.name_km,
            qtyPcs: 0,
            revenueUsd: 0
          };
          cur.qtyPcs += Number(it.quantity_pcs ?? 0);
          cur.revenueUsd = round4(cur.revenueUsd + Number(it.line_total_usd ?? 0));
          byProductMap.set(p.id, cur);
        }
        const byStaffMap = /* @__PURE__ */ new Map();
        for (const s of filteredSales) {
          const sid = s.seller_id ?? "unknown";
          const u = s.seller_id ? userById.get(s.seller_id) : null;
          const cur = byStaffMap.get(sid) ?? {
            staffId: sid,
            name: u?.full_name_en ?? u?.email ?? s.seller_name_snapshot ?? "Staff",
            orders: 0,
            salesUsd: 0
          };
          cur.orders += 1;
          cur.salesUsd = round4(cur.salesUsd + Number(s.total_usd ?? 0));
          byStaffMap.set(sid, cur);
        }
        res.json({
          ok: true,
          permissions: { canSales, canFinance, canPurchases, canInventory },
          kpis: {
            totalSalesUsd: canSales ? totalSalesUsd : null,
            invoiceCount: canSales ? filteredSales.length : null,
            grossProfitUsd: canFinance ? round4(totalSalesUsd - totalCogsUsd) : null,
            operatingExpensesUsd: canFinance ? totalExpensesUsd : null,
            customerReceivablesUsd: canSales ? round4((customers ?? []).reduce((sum, c) => sum + Number(c.outstanding_balance_usd ?? 0), 0)) : null,
            inventoryValuationUsd: canInventory ? round4((balances ?? []).reduce((sum, b) => sum + Number(b.quantity_pcs ?? 0) * Number(b.wac_usd_snapshot ?? 0), 0)) : null
          },
          byPeriod: Array.from(byPeriodMap.values()).sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
          byProduct: Array.from(byProductMap.values()).sort((a, b) => b.revenueUsd - a.revenueUsd).slice(0, 10),
          byStaff: Array.from(byStaffMap.values()).sort((a, b) => b.salesUsd - a.salesUsd)
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/reports/:reportType",
    requireAuthAndPermission("reports.view"),
    async (req, res, next) => {
      try {
        const reportType = req.params.reportType;
        if (!VALID_REPORT_TYPES.has(reportType)) {
          throw new AppError("NOT_FOUND", { message: "Unknown report type." });
        }
        const filters = parseReportFilters(req.query);
        const report = await generateReportPayload(reportType, filters);
        res.json({ ok: true, report, filters });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/reports/:reportType/export",
    requireAuthAndPermission("reports.export"),
    async (req, res, next) => {
      try {
        const reportType = req.params.reportType;
        if (!VALID_REPORT_TYPES.has(reportType)) {
          throw new AppError("NOT_FOUND", { message: "Unknown report type." });
        }
        const format = typeof req.query.format === "string" ? req.query.format.toLowerCase() : "xlsx";
        const filters = parseReportFilters(req.query);
        const report = await generateReportPayload(reportType, filters);
        await writePhase3Audit({
          actorUserId: req.auth.userId,
          action: "REPORT_EXPORT",
          module: "reports",
          recordId: reportType,
          afterValue: {
            reportType,
            format,
            rowCount: report.rows.length,
            filters
          }
        });
        if (format === "json") {
          res.json({ ok: true, report, exportedAt: (/* @__PURE__ */ new Date()).toISOString() });
          return;
        }
        const dateLabel = `${filters.from ?? "Start"} to ${filters.to ?? "Today"} \xB7 Generated ${(/* @__PURE__ */ new Date()).toISOString().slice(0, 19).replace("T", " ")}`;
        const buffer = await buildReportWorkbookBuffer({
          sheetTitle: report.titleEn,
          reportTitle: `RetailPro \u2014 ${report.titleEn} (${report.titleKm})`,
          subtitle: dateLabel,
          columns: report.columns,
          rows: report.rows
        });
        res.setHeader(
          "Content-Type",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="retailpro-${reportType}-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.xlsx"`
        );
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    }
  );
  return router;
}

// src/modules/sales/routes.ts
import { Router as Router8 } from "express";

// src/lib/utils/sales.ts
function computeAvailableCreditUsd(creditLimitUsd, outstandingBalanceUsd) {
  return fromUnits4(Math.max(0, toUnits4(creditLimitUsd) - toUnits4(outstandingBalanceUsd)));
}
function computePosTotals(params) {
  const fx = params.fxRateUsdToKhr > 0 ? params.fxRateUsdToKhr : 4100;
  let subtotalUsdUnits = 0;
  let subtotalKhr = 0;
  const lines = params.items.map((item) => {
    const rawUsd = params.priceType === "WHOLESALE" ? item.wholesalePriceUsd : item.retailPriceUsd;
    const rawKhr = params.priceType === "WHOLESALE" ? item.wholesalePriceKhr : item.retailPriceKhr;
    const unitPriceUsdUnits = rawUsd > 0 ? toUnits4(rawUsd) : toUnits4(rawKhr > 0 ? rawKhr / fx : 0);
    const unitPriceUsd = fromUnits4(unitPriceUsdUnits);
    const unitPriceKhr = rawKhr > 0 ? roundKhr(rawKhr) : roundKhr(unitPriceUsd * fx);
    const lineTotalUsdUnits = unitPriceUsdUnits * item.quantityPcs;
    const lineTotalKhr = roundKhr(unitPriceKhr * item.quantityPcs);
    subtotalUsdUnits += lineTotalUsdUnits;
    subtotalKhr += lineTotalKhr;
    return {
      variantId: item.variantId,
      quantityPcs: item.quantityPcs,
      unitPriceUsd,
      unitPriceKhr,
      lineTotalUsd: fromUnits4(lineTotalUsdUnits),
      lineTotalKhr
    };
  });
  const subtotalUsd = fromUnits4(subtotalUsdUnits);
  subtotalKhr = roundKhr(subtotalKhr);
  let discountUsdUnits = 0;
  if (params.discountType === "PERCENTAGE") {
    const pct = Math.min(100, Math.max(0, params.discountValue));
    const pctUnits = toUnits4(pct);
    discountUsdUnits = Math.round(subtotalUsdUnits * pctUnits / 1e6);
  } else if (params.discountType === "FIXED_AMOUNT") {
    const rawDiscountUnits = params.currencyCode === "KHR" ? toUnits4(params.discountValue / fx) : toUnits4(params.discountValue);
    discountUsdUnits = Math.min(subtotalUsdUnits, Math.max(0, rawDiscountUnits));
  }
  const discountUsd = fromUnits4(discountUsdUnits);
  const totalUsd = fromUnits4(Math.max(0, subtotalUsdUnits - discountUsdUnits));
  const totalKhr = subtotalUsdUnits > 0 ? roundKhr(Math.max(0, subtotalKhr - discountUsd * fx)) : 0;
  return {
    lines,
    subtotalUsd,
    subtotalKhr,
    discountUsd,
    totalUsd,
    totalKhr
  };
}
function validateRoleDiscountCap(params) {
  if (params.discountUsd <= 0) {
    return { allowed: true, effectivePct: 0 };
  }
  const effectivePct = params.subtotalUsd > 0 ? roundUsd(params.discountUsd / params.subtotalUsd * 100) : 100;
  const pctAllowed = effectivePct <= params.maxDiscountPct + 0.01;
  const usdAllowed = params.discountUsd <= params.maxDiscountUsd + 0.01;
  return {
    allowed: pctAllowed && usdAllowed,
    effectivePct
  };
}
function evaluateVoidThreshold(params) {
  const isAdmin = params.actorRoleKey === "admin";
  const canAutoExecute = params.saleTotalUsd <= params.autoApproveMaxUsd + 1e-3 && (params.saleTotalUsd <= params.requiresAdminAboveUsd + 1e-3 || isAdmin);
  const requiresAdminApproval = params.saleTotalUsd > params.requiresAdminAboveUsd + 1e-3;
  return {
    canAutoExecute,
    requiresAdminApproval
  };
}

// src/modules/sales/routes.ts
function mapSalesAuditAction(event) {
  if (event === "CREDIT_LIMIT_CHANGE") return "CREDIT_LIMIT_CHANGE";
  if (event === "DISCOUNT_CHANGE") return "DISCOUNT_CHANGE";
  if (event === "SETTINGS_CHANGE") return "SETTINGS_CHANGE";
  if (event === "PAYMENT") return "PAYMENT";
  if (event.startsWith("SALE")) return "SALE";
  if (event.includes("UPDATE")) return "UPDATE";
  return "CREATE";
}
async function writeSalesAudit(params) {
  await writePhase3Audit({
    actorUserId: params.actorUserId,
    action: mapSalesAuditAction(params.event),
    module: params.module,
    recordId: params.recordId,
    beforeValue: params.beforeValue,
    afterValue: params.afterValue,
    metadata: { event: params.event, actorEmail: params.actorEmail }
  });
}
var PUBLIC_SALE_ITEM_COLUMNS = "id, sale_id, variant_id, location_id, sku_snapshot, product_name_en_snapshot, product_name_km_snapshot, quantity_pcs, returned_qty_pcs, price_type, unit_price_usd_snapshot, unit_price_khr_snapshot, line_total_usd, line_total_khr, created_at";
var PUBLIC_SALES_RETURN_ITEM_COLUMNS = "id, sales_return_id, sale_item_id, variant_id, location_id, stock_condition, quantity_pcs, unit_price_usd_snapshot, refund_usd, debt_reduction_usd, created_at";
function sanitizePostgrestSearchTerm(raw) {
  return raw.trim().replace(/[,()*\\]/g, " ").replace(/[%_]/g, "").replace(/\s+/g, " ").slice(0, 80).trim();
}
function canViewSaleCostSnapshot(effectivePermissions) {
  return effectivePermissions.includes("reports.view") || effectivePermissions.includes("purchases.view");
}
function stripCostSnapshotFromSale(sale, canViewCost) {
  if (canViewCost || !sale) return sale;
  const clone = { ...sale };
  if (Array.isArray(clone.sale_items)) {
    clone.sale_items = clone.sale_items.map((item) => {
      if (!item || typeof item !== "object") return item;
      const { cost_wac_usd_snapshot: _hidden, ...rest } = item;
      return rest;
    });
  }
  if (Array.isArray(clone.sales_return_items)) {
    clone.sales_return_items = clone.sales_return_items.map((item) => {
      if (!item || typeof item !== "object") return item;
      const { original_cost_wac_usd_snapshot: _hidden, ...rest } = item;
      return rest;
    });
  }
  return clone;
}
async function nextDocNumber(docType) {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient.rpc("generate_next_document_number", {
    p_document_type: docType,
    p_year: (/* @__PURE__ */ new Date()).getUTCFullYear()
  });
  if (error || !data) {
    throw mapPostgresError(error);
  }
  return String(data);
}
function createPhase5SalesRouter() {
  const router = Router8();
  router.get(
    "/customers",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const search = typeof req.query.search === "string" ? req.query.search.trim().toLowerCase() : "";
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("customers").select("*").order("created_at", { ascending: false });
        if (error) throw mapPostgresError(error);
        const rows = (data ?? []).filter((row) => {
          if (!search) return true;
          return row.customer_code.toLowerCase().includes(search) || row.name_en.toLowerCase().includes(search) || row.name_km.toLowerCase().includes(search) || (row.phone ?? "").toLowerCase().includes(search);
        }).map((row) => {
          const creditLimitUsd = Number(row.credit_limit_usd ?? 0);
          const outstandingBalanceUsd = Number(row.outstanding_balance_usd ?? 0);
          return {
            id: row.id,
            customerCode: row.customer_code,
            customerType: row.customer_type,
            nameEn: row.name_en,
            nameKm: row.name_km,
            phone: row.phone,
            email: row.email,
            addressEn: row.address_en,
            addressKm: row.address_km,
            creditLimitUsd,
            outstandingBalanceUsd,
            availableCreditUsd: computeAvailableCreditUsd(creditLimitUsd, outstandingBalanceUsd),
            notes: row.notes,
            isActive: row.is_active,
            createdAt: row.created_at
          };
        });
        res.json({ ok: true, customers: rows });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/customers/:id",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: customer, error: custErr }, { data: sales }, { data: ledger }] = await Promise.all([
          adminClient.from("customers").select("*").eq("id", id).maybeSingle(),
          adminClient.from("sales").select("id, invoice_number, status, currency_code, total_usd, paid_usd, outstanding_usd, created_at").eq("customer_id", id).order("created_at", { ascending: false }).limit(100),
          adminClient.from("customer_ledger_entries").select("*").eq("customer_id", id).order("created_at", { ascending: false }).limit(100)
        ]);
        if (custErr) throw mapPostgresError(custErr);
        if (!customer) throw new AppError("NOT_FOUND");
        const creditLimitUsd = Number(customer.credit_limit_usd ?? 0);
        const outstandingBalanceUsd = Number(customer.outstanding_balance_usd ?? 0);
        res.json({
          ok: true,
          customer: {
            id: customer.id,
            customerCode: customer.customer_code,
            customerType: customer.customer_type,
            nameEn: customer.name_en,
            nameKm: customer.name_km,
            phone: customer.phone,
            email: customer.email,
            addressEn: customer.address_en,
            addressKm: customer.address_km,
            creditLimitUsd,
            outstandingBalanceUsd,
            availableCreditUsd: computeAvailableCreditUsd(creditLimitUsd, outstandingBalanceUsd),
            notes: customer.notes,
            isActive: customer.is_active,
            createdAt: customer.created_at
          },
          purchaseHistory: sales ?? [],
          ledgerHistory: ledger ?? []
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/customers",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(customerCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("customers").insert({
          customer_code: body.customerCode,
          customer_type: body.customerType,
          name_en: body.nameEn,
          name_km: body.nameKm,
          phone: body.phone || null,
          email: body.email || null,
          address_en: body.addressEn || null,
          address_km: body.addressKm || null,
          credit_limit_usd: body.creditLimitUsd,
          notes: body.notes || null,
          is_active: body.isActive,
          created_by: req.auth.profile.id,
          updated_by: req.auth.profile.id
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "CUSTOMER_CREATED",
          module: "sales",
          recordId: data.id,
          afterValue: data
        });
        res.status(201).json({ ok: true, customer: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/customers/:id",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(customerUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing, error: exErr } = await adminClient.from("customers").select("*").eq("id", id).maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!existing) throw new AppError("NOT_FOUND");
        const creditLimitChanging = body.creditLimitUsd !== void 0 && Number(body.creditLimitUsd) !== Number(existing.credit_limit_usd);
        if (creditLimitChanging && !req.auth.effectivePermissions.includes("pos.discount") && !req.auth.effectivePermissions.includes("settings.manage")) {
          throw new AppError("AUTH_FORBIDDEN");
        }
        const patch = {
          updated_by: req.auth.profile.id,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        };
        if (body.customerCode !== void 0) patch.customer_code = body.customerCode;
        if (body.customerType !== void 0) patch.customer_type = body.customerType;
        if (body.nameEn !== void 0) patch.name_en = body.nameEn;
        if (body.nameKm !== void 0) patch.name_km = body.nameKm;
        if (body.phone !== void 0) patch.phone = body.phone || null;
        if (body.email !== void 0) patch.email = body.email || null;
        if (body.addressEn !== void 0) patch.address_en = body.addressEn || null;
        if (body.addressKm !== void 0) patch.address_km = body.addressKm || null;
        if (body.creditLimitUsd !== void 0) patch.credit_limit_usd = body.creditLimitUsd;
        if (body.notes !== void 0) patch.notes = body.notes || null;
        if (body.isActive !== void 0) patch.is_active = body.isActive;
        const { data: updated, error } = await adminClient.from("customers").update(patch).eq("id", id).select("*").single();
        if (error) throw mapPostgresError(error);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: creditLimitChanging ? "CREDIT_LIMIT_CHANGE" : "CUSTOMER_UPDATED",
          module: "sales",
          recordId: id,
          beforeValue: existing,
          afterValue: updated
        });
        res.json({ ok: true, customer: updated });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/pos/discount-limits",
    requireAuthAndPermission("pos.access"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: limits, error }, { data: roles }] = await Promise.all([
          adminClient.from("role_discount_limits").select("*"),
          adminClient.from("roles").select("id, role_key, name_en, name_km").eq("is_active", true)
        ]);
        if (error) throw mapPostgresError(error);
        const limitMap = new Map((limits ?? []).map((l) => [l.role_id, l]));
        const items = (roles ?? []).map((role) => {
          const lim = limitMap.get(role.id);
          return {
            roleId: role.id,
            roleKey: role.role_key,
            roleNameEn: role.name_en,
            roleNameKm: role.name_km,
            maxDiscountPct: Number(lim?.max_discount_pct ?? (role.role_key === "admin" ? 100 : 0)),
            maxDiscountUsd: Number(lim?.max_discount_usd ?? (role.role_key === "admin" ? 1e5 : 0)),
            allowWholesalePrice: Boolean(
              lim?.allow_wholesale_price ?? ["admin", "manager"].includes(role.role_key)
            ),
            allowCreditSale: Boolean(
              lim?.allow_credit_sale ?? ["admin", "manager"].includes(role.role_key)
            )
          };
        });
        res.json({ ok: true, limits: items });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/pos/discount-limits",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(roleDiscountLimitUpsertSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("role_discount_limits").upsert(
          {
            role_id: body.roleId,
            max_discount_pct: body.maxDiscountPct,
            max_discount_usd: body.maxDiscountUsd,
            allow_wholesale_price: body.allowWholesalePrice,
            allow_credit_sale: body.allowCreditSale,
            updated_by: req.auth.profile.id,
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          },
          { onConflict: "role_id" }
        ).select("*").single();
        if (error) throw mapPostgresError(error);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "DISCOUNT_CHANGE",
          module: "sales",
          recordId: body.roleId,
          afterValue: data
        });
        res.json({ ok: true, limit: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/pos/void-thresholds",
    requireAuthAndPermission("pos.access"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("void_approval_thresholds").select("*, roles(role_key)").order("transaction_type", { ascending: true });
        if (error) throw mapPostgresError(error);
        const thresholds = (data ?? []).map((row) => ({
          id: row.id,
          transactionType: row.transaction_type,
          roleId: row.role_id,
          roleKey: row.roles?.role_key ?? null,
          autoApproveMaxUsd: Number(row.auto_approve_max_usd),
          requiresAdminAboveUsd: Number(row.requires_admin_above_usd),
          isActive: row.is_active
        }));
        res.json({ ok: true, thresholds });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/pos/void-thresholds",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(voidThresholdUpsertSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const roleId = body.roleId ? body.roleId : null;
        let existingQuery = adminClient.from("void_approval_thresholds").select("id").eq("transaction_type", body.transactionType);
        existingQuery = roleId ? existingQuery.eq("role_id", roleId) : existingQuery.is("role_id", null);
        const { data: existing } = await existingQuery.maybeSingle();
        const payload = {
          transaction_type: body.transactionType,
          role_id: roleId,
          auto_approve_max_usd: body.autoApproveMaxUsd,
          requires_admin_above_usd: body.requiresAdminAboveUsd,
          is_active: body.isActive,
          updated_by: req.auth.profile.id,
          updated_at: (/* @__PURE__ */ new Date()).toISOString()
        };
        const { data, error } = existing ? await adminClient.from("void_approval_thresholds").update(payload).eq("id", existing.id).select("*").single() : await adminClient.from("void_approval_thresholds").insert(payload).select("*").single();
        if (error) throw mapPostgresError(error);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "SETTINGS_CHANGE",
          module: "sales",
          recordId: data.id,
          afterValue: data
        });
        res.json({ ok: true, threshold: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/pos/preferences",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("pos_user_preferences").select("*").eq("user_id", req.auth.profile.id).maybeSingle();
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          preference: {
            userId: req.auth.profile.id,
            layoutMode: data?.layout_mode ?? "GRID",
            cartPosition: data?.cart_position ?? "RIGHT",
            defaultPriceType: data?.default_price_type ?? "RETAIL",
            quickActions: Array.isArray(data?.quick_actions) ? data.quick_actions : ["HOLD_CART", "RETAIL_WHOLESALE", "OPEN_SESSION"]
          }
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.put(
    "/pos/preferences",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(posPreferencesUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("pos_user_preferences").upsert(
          {
            user_id: req.auth.profile.id,
            layout_mode: body.layoutMode,
            cart_position: body.cartPosition,
            default_price_type: body.defaultPriceType,
            quick_actions: body.quickActions,
            updated_at: (/* @__PURE__ */ new Date()).toISOString()
          },
          { onConflict: "user_id" }
        ).select("*").single();
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, preference: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/cash-registers",
    requireAuthAndPermission("pos.access"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("cash_registers").select("*").order("code", { ascending: true });
        if (error) throw mapPostgresError(error);
        res.json({
          ok: true,
          registers: (data ?? []).map((r) => ({
            id: r.id,
            code: r.code,
            nameEn: r.name_en,
            nameKm: r.name_km,
            warehouseId: r.warehouse_id,
            isActive: r.is_active
          }))
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/cash-registers",
    requireAuthAndPermission("settings.manage"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(cashRegisterCreateSchema, req.body);
        const { warehouseId } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("cash_registers").insert({
          code: body.code,
          name_en: body.nameEn,
          name_km: body.nameKm,
          warehouse_id: warehouseId
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, register: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/cash-sessions",
    requireAuthAndPermission("pos.access"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("cash_sessions").select("*, cash_registers(code, name_en, name_km), opener:user_profiles!cash_sessions_opened_by_fkey(email)").order("opened_at", { ascending: false }).limit(100);
        if (error) throw mapPostgresError(error);
        const sessions = (data ?? []).map((row) => {
          const reg = row.cash_registers;
          const opener = row.opener;
          const openingUsd = Number(row.opening_usd ?? 0);
          const cashInUsd = Number(row.cash_in_usd ?? 0);
          const cashOutUsd = Number(row.cash_out_usd ?? 0);
          const openingKhr = Number(row.opening_khr ?? 0);
          const cashInKhr = Number(row.cash_in_khr ?? 0);
          const cashOutKhr = Number(row.cash_out_khr ?? 0);
          return {
            id: row.id,
            sessionNumber: row.session_number,
            registerId: row.register_id,
            registerCode: reg?.code,
            registerNameEn: reg?.name_en,
            registerNameKm: reg?.name_km,
            status: row.status,
            openedBy: row.opened_by,
            openedByEmail: opener?.email ?? null,
            openedAt: row.opened_at,
            openingUsd,
            openingKhr,
            cashInUsd,
            cashInKhr,
            cashOutUsd,
            cashOutKhr,
            expectedUsd: row.status === "OPEN" ? round4(openingUsd + cashInUsd - cashOutUsd) : Number(row.expected_usd ?? 0),
            expectedKhr: row.status === "OPEN" ? roundKhr(openingKhr + cashInKhr - cashOutKhr) : Number(row.expected_khr ?? 0),
            actualUsd: row.actual_usd !== null ? Number(row.actual_usd) : null,
            actualKhr: row.actual_khr !== null ? Number(row.actual_khr) : null,
            differenceUsd: row.difference_usd !== null ? Number(row.difference_usd) : null,
            differenceKhr: row.difference_khr !== null ? Number(row.difference_khr) : null,
            closedBy: row.closed_by,
            closedAt: row.closed_at,
            closingNotes: row.closing_notes,
            reviewedBy: row.reviewed_by,
            reviewedAt: row.reviewed_at,
            reviewNotes: row.review_notes
          };
        });
        res.json({ ok: true, sessions });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/cash-sessions/open",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(cashSessionOpenSchema, req.body);
        const sessionNumber = `CS-${(/* @__PURE__ */ new Date()).getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const adminClient = createServerAdminSupabaseClient();
        const { data: sessionId, error } = await adminClient.rpc("open_cash_session", {
          p_register_id: body.registerId,
          p_session_number: sessionNumber,
          p_opening_usd: body.openingUsd,
          p_opening_khr: body.openingKhr,
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "CASH_SESSION_OPENED",
          module: "sales",
          recordId: String(sessionId),
          afterValue: { sessionNumber, ...body }
        });
        res.status(201).json({ ok: true, sessionId, sessionNumber });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/cash-sessions/:id/close",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(cashSessionCloseSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: sessionRow, error: sessErr } = await adminClient.from("cash_sessions").select("id, status, opened_by").eq("id", id).maybeSingle();
        if (sessErr) throw mapPostgresError(sessErr);
        if (!sessionRow) throw new AppError("NOT_FOUND");
        if (sessionRow.status !== "OPEN") throw new AppError("CASH_SESSION_CLOSED");
        const canCloseOthers = req.auth.effectivePermissions.includes("sales.void");
        if (sessionRow.opened_by !== req.auth.profile.id && !canCloseOthers) {
          throw new AppError("AUTH_FORBIDDEN", {
            messages: {
              en: "You can only close a cash session that you opened unless authorized to review drawers.",
              km: "\u17A2\u17D2\u1793\u1780\u17A2\u17B6\u1785\u1794\u17B7\u1791\u1794\u17B6\u1793\u178F\u17C2\u179C\u1782\u17D2\u1782\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u178A\u17C2\u179B\u17A2\u17D2\u1793\u1780\u1794\u17B6\u1793\u1794\u17BE\u1780\u1794\u17C9\u17BB\u178E\u17D2\u178E\u17C4\u17C7 \u179B\u17BE\u1780\u179B\u17C2\u1784\u178F\u17C2\u17A2\u17D2\u1793\u1780\u1798\u17B6\u1793\u179F\u17B7\u1791\u17D2\u1792\u17B7\u178F\u17D2\u179A\u17BD\u178F\u1796\u17B7\u1793\u17B7\u178F\u17D2\u1799\u17D4"
            }
          });
        }
        const { data, error } = await adminClient.rpc("close_cash_session", {
          p_session_id: id,
          p_actual_usd: body.actualUsd,
          p_actual_khr: body.actualKhr,
          p_closing_notes: body.closingNotes || "",
          p_actor_user_id: req.auth.profile.id
        });
        if (error) throw mapPostgresError(error);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "CASH_SESSION_CLOSED",
          module: "sales",
          recordId: id,
          afterValue: { ...body, summary: data }
        });
        res.json({ ok: true, summary: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/cash-sessions/:id/review",
    requireAuthAndPermission("sales.void"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(cashSessionReviewSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("cash_sessions").update({
          reviewed_by: req.auth.profile.id,
          reviewed_at: (/* @__PURE__ */ new Date()).toISOString(),
          review_notes: body.reviewNotes || null
        }).eq("id", id).eq("status", "CLOSED").select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({ ok: true, session: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/pos/held-carts",
    requireAuthAndPermission("pos.access"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("pos_held_carts").select("*, customers(customer_code, name_en, name_km)").eq("status", "HELD").order("created_at", { ascending: false }).limit(50);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, heldCarts: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/pos/held-carts",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(posHeldCartCreateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("pos_held_carts").insert({
          cart_label: body.cartLabel,
          cashier_user_id: req.auth.profile.id,
          customer_id: body.customerId || null,
          price_type: body.priceType,
          currency_code: body.currencyCode,
          discount_type: body.discountType,
          discount_value: body.discountValue,
          notes: body.notes || null,
          items: body.items,
          status: "HELD"
        }).select("*").single();
        if (error) throw mapPostgresError(error);
        res.status(201).json({ ok: true, heldCart: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/pos/held-carts/:id/resume",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("pos_held_carts").update({ status: "RESUMED", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", id).eq("status", "HELD").select("*").maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({ ok: true, heldCart: data });
      } catch (err) {
        next(err);
      }
    }
  );
  router.delete(
    "/pos/held-carts/:id",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();
        const { error } = await adminClient.from("pos_held_carts").update({ status: "DISCARDED", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", id);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/sales",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const searchTerm = typeof req.query.search === "string" ? sanitizePostgrestSearchTerm(req.query.search) : "";
        const canViewCost = canViewSaleCostSnapshot(req.auth.effectivePermissions);
        const itemSelect = canViewCost ? "*" : PUBLIC_SALE_ITEM_COLUMNS;
        const adminClient = createServerAdminSupabaseClient();
        let query = adminClient.from("sales").select(`*, sale_items(${itemSelect}), sale_payments(*)`);
        if (searchTerm) {
          query = query.or(
            `invoice_number.ilike.%${searchTerm}%,customer_name_snapshot.ilike.%${searchTerm}%,customer_phone_snapshot.ilike.%${searchTerm}%`
          );
        }
        const { data, error } = await query.order("created_at", { ascending: false }).limit(100);
        if (error) throw mapPostgresError(error);
        const sales = (data ?? []).map(
          (row) => stripCostSnapshotFromSale(row, canViewCost)
        );
        res.json({ ok: true, sales });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/sales/:id",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const canViewCost = canViewSaleCostSnapshot(req.auth.effectivePermissions);
        const itemSelect = canViewCost ? "*" : PUBLIC_SALE_ITEM_COLUMNS;
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("sales").select(`*, sale_items(${itemSelect}), sale_payments(*)`).eq("id", id).maybeSingle();
        if (error) throw mapPostgresError(error);
        if (!data) throw new AppError("NOT_FOUND");
        res.json({
          ok: true,
          sale: stripCostSnapshotFromSale(data, canViewCost)
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/sales/checkout",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(posCheckoutSchema, req.body);
        await assertNoActiveModeALock();
        const { warehouseId, fxRateUsdToKhr } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const canViewCost = canViewSaleCostSnapshot(req.auth.effectivePermissions);
        const itemSelect = canViewCost ? "*" : PUBLIC_SALE_ITEM_COLUMNS;
        const { data: existingSale } = await adminClient.from("sales").select(`*, sale_items(${itemSelect}), sale_payments(*)`).eq("idempotency_key", body.idempotencyKey).maybeSingle();
        if (existingSale) {
          res.json({
            ok: true,
            sale: stripCostSnapshotFromSale(
              existingSale,
              canViewCost
            ),
            idempotentReplay: true
          });
          return;
        }
        const { data: rolePolicy } = await adminClient.from("role_discount_limits").select("*").eq("role_id", req.auth.profile.roleId).maybeSingle();
        const roleKey = req.auth.profile.roleKey;
        const allowWholesale = Boolean(
          rolePolicy?.allow_wholesale_price ?? ["admin", "manager"].includes(roleKey)
        );
        const allowCredit = Boolean(
          rolePolicy?.allow_credit_sale ?? ["admin", "manager"].includes(roleKey)
        );
        if (body.priceType === "WHOLESALE" && !allowWholesale) {
          throw new AppError("AUTH_FORBIDDEN", {
            message: "Your role is not permitted to select wholesale pricing."
          });
        }
        const checkoutCashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        const hasCashTender = body.payments.some((p) => p.paymentMethod === "CASH");
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId: checkoutCashSessionId,
          actorUserId: req.auth.profile.id,
          requireCashSession: hasCashTender
        });
        const orderedItems = [...body.items].sort((a, b) => {
          const cmp = a.variantId.localeCompare(b.variantId);
          if (cmp !== 0) return cmp;
          return (a.locationId || "").localeCompare(b.locationId || "");
        });
        const variantIds = Array.from(new Set(orderedItems.map((it) => it.variantId)));
        const { data: variantRows, error: varErr } = await adminClient.from("product_variants").select(
          "id, sku, is_active, current_wac_usd, products(id, is_active, retail_price_usd, retail_price_khr, wholesale_price_usd, wholesale_price_khr)"
        ).in("id", variantIds);
        if (varErr) throw mapPostgresError(varErr);
        const variantMap = new Map((variantRows ?? []).map((v) => [v.id, v]));
        const calcInputs = orderedItems.map((line) => {
          const v = variantMap.get(line.variantId);
          const prod = v?.products;
          if (!v || !v.is_active || !prod || !prod.is_active) {
            throw new AppError("VALIDATION_FAILED", {
              message: "One or more selected variants or products are inactive or missing."
            });
          }
          return {
            variantId: line.variantId,
            quantityPcs: line.quantityPcs,
            retailPriceUsd: Number(prod.retail_price_usd ?? 0),
            retailPriceKhr: Number(prod.retail_price_khr ?? 0),
            wholesalePriceUsd: Number(prod.wholesale_price_usd ?? 0),
            wholesalePriceKhr: Number(prod.wholesale_price_khr ?? 0)
          };
        });
        const totals = computePosTotals({
          items: calcInputs,
          priceType: body.priceType,
          currencyCode: body.currencyCode,
          discountType: body.discountType,
          discountValue: body.discountValue,
          fxRateUsdToKhr
        });
        if (totals.discountUsd > 0) {
          if (!req.auth.effectivePermissions.includes("pos.discount")) {
            throw new AppError("DISCOUNT_LIMIT_EXCEEDED");
          }
          const maxPct = Number(rolePolicy?.max_discount_pct ?? (roleKey === "admin" ? 100 : 0));
          const maxUsd = Number(rolePolicy?.max_discount_usd ?? (roleKey === "admin" ? 1e5 : 0));
          const capCheck = validateRoleDiscountCap({
            subtotalUsd: totals.subtotalUsd,
            discountUsd: totals.discountUsd,
            maxDiscountPct: maxPct,
            maxDiscountUsd: maxUsd
          });
          if (!capCheck.allowed) {
            throw new AppError("DISCOUNT_LIMIT_EXCEEDED");
          }
        }
        const normalizedPayments = body.payments.map((p) => {
          const amountUsd = p.currencyCode === "KHR" ? round4(p.amountOriginal / fxRateUsdToKhr) : round4(p.amountOriginal);
          return {
            paymentMethod: p.paymentMethod,
            currencyCode: p.currencyCode,
            amountOriginal: p.amountOriginal,
            amountUsd,
            referenceNo: p.referenceNo || "",
            notes: p.notes || ""
          };
        });
        const totalPaidUsd = round4(
          normalizedPayments.reduce((sum, p) => sum + p.amountUsd, 0)
        );
        const unpaidUsd = round4(Math.max(0, totals.totalUsd - totalPaidUsd));
        if (!body.customerId && unpaidUsd > 0.01) {
          throw new AppError("WALK_IN_CREDIT_FORBIDDEN");
        }
        if (body.customerId && unpaidUsd > 0.01 && !allowCredit) {
          throw new AppError("AUTH_FORBIDDEN", {
            message: "Your role is not authorized to approve credit sales."
          });
        }
        const rpcItems = orderedItems.map((line, idx) => {
          const computed = totals.lines[idx];
          return {
            variantId: line.variantId,
            locationId: line.locationId || null,
            quantityPcs: line.quantityPcs,
            unitPriceUsd: computed?.unitPriceUsd ?? 0,
            unitPriceKhr: computed?.unitPriceKhr ?? 0
          };
        });
        const baseCheckoutArgs = {
          p_idempotency_key: body.idempotencyKey,
          p_warehouse_id: warehouseId,
          p_cash_session_id: checkoutCashSessionId,
          p_customer_id: body.customerId || null,
          p_price_type: body.priceType,
          p_currency_code: body.currencyCode,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_discount_type: body.discountType,
          p_discount_value: body.discountValue,
          p_discount_usd: totals.discountUsd,
          p_subtotal_usd: totals.subtotalUsd,
          p_total_usd: totals.totalUsd,
          p_total_khr: totals.totalKhr,
          p_notes: body.notes || "",
          p_seller_id: req.auth.profile.id,
          p_seller_name: req.auth.profile.fullNameEn,
          p_items: rpcItems,
          p_payments: normalizedPayments
        };
        let { data: saleId, error: rpcErr } = await adminClient.rpc("confirm_pos_checkout", {
          p_invoice_number: null,
          ...baseCheckoutArgs
        });
        if (rpcErr && rpcErr.code === "23502" && rpcErr.message?.includes("invoice_number")) {
          const fallbackInvoiceNumber = await nextDocNumber("SALES_INVOICE");
          const retry = await adminClient.rpc("confirm_pos_checkout", {
            p_invoice_number: fallbackInvoiceNumber,
            ...baseCheckoutArgs
          });
          saleId = retry.data;
          rpcErr = retry.error;
        }
        if (rpcErr) throw mapPostgresError(rpcErr);
        const { data: createdSale } = await adminClient.from("sales").select(`*, sale_items(${itemSelect}), sale_payments(*)`).eq("id", saleId).single();
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "SALE_COMPLETED",
          module: "sales",
          recordId: String(saleId),
          afterValue: {
            invoiceNumber: createdSale?.invoice_number ?? null,
            totalUsd: roundUsd(totals.totalUsd),
            paidUsd: totalPaidUsd,
            outstandingUsd: unpaidUsd
          }
        });
        res.status(201).json({
          ok: true,
          sale: createdSale ? stripCostSnapshotFromSale(createdSale, canViewCost) : createdSale
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.patch(
    "/sales/:id/nonfinancial",
    requireAuthAndPermission("sales.void"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleNonFinancialUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: beforeSale, error: exErr } = await adminClient.from("sales").select("*").eq("id", id).maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!beforeSale) throw new AppError("NOT_FOUND");
        const nextCustomerId = body.customerId !== void 0 ? body.customerId : beforeSale.customer_id;
        const { error: rpcErr } = await adminClient.rpc("reallocate_invoice_customer", {
          p_sale_id: id,
          p_new_customer_id: nextCustomerId,
          p_note: body.notes ?? "",
          p_phone: body.customerPhone ?? "",
          p_address: body.customerAddress ?? "",
          p_actor_user_id: req.auth.profile.id
        });
        if (rpcErr) throw mapPostgresError(rpcErr);
        const canViewCost = canViewSaleCostSnapshot(req.auth.effectivePermissions);
        const itemSelect = canViewCost ? "*" : PUBLIC_SALE_ITEM_COLUMNS;
        const { data: afterSale } = await adminClient.from("sales").select(`*, sale_items(${itemSelect}), sale_payments(*)`).eq("id", id).single();
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "SALE_NONFINANCIAL_UPDATED",
          module: "sales",
          recordId: id,
          beforeValue: {
            customer_id: beforeSale.customer_id,
            customer_name_snapshot: beforeSale.customer_name_snapshot,
            customer_phone_snapshot: beforeSale.customer_phone_snapshot,
            customer_address_snapshot: beforeSale.customer_address_snapshot,
            notes: beforeSale.notes
          },
          afterValue: afterSale
        });
        res.json({
          ok: true,
          sale: afterSale ? stripCostSnapshotFromSale(afterSale, canViewCost) : afterSale
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/sales-returns",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const canViewCost = canViewSaleCostSnapshot(req.auth.effectivePermissions);
        const returnItemSelect = canViewCost ? "*" : PUBLIC_SALES_RETURN_ITEM_COLUMNS;
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("sales_returns").select(`*, sales(invoice_number), customers(customer_code, name_en, name_km), sales_return_items(${returnItemSelect})`).order("created_at", { ascending: false }).limit(100);
        if (error) throw mapPostgresError(error);
        const returns = (data ?? []).map(
          (row) => stripCostSnapshotFromSale(row, canViewCost)
        );
        res.json({ ok: true, returns });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/sales-returns",
    requireAuthAndPermission("pos.access"),
    async (req, res, next) => {
      try {
        const body = parseWithAppError(salesReturnCreateSchema, req.body);
        await assertNoActiveModeALock();
        const { fxRateUsdToKhr } = await getActiveStoreSettings();
        const adminClient = createServerAdminSupabaseClient();
        const returnCashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        const hasCashRefund = body.items.some((it) => Number(it.refundUsd ?? 0) > 0);
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId: returnCashSessionId,
          actorUserId: req.auth.profile.id,
          requireCashSession: hasCashRefund,
          missingSessionMessageEn: "An open cash session belonging to your account is required when issuing a cash refund.",
          missingSessionMessageKm: "\u178F\u1798\u17D2\u179A\u17BC\u179C\u17B1\u17D2\u1799\u1798\u17B6\u1793\u179C\u1782\u17D2\u1782\u179F\u17B6\u1785\u17CB\u1794\u17D2\u179A\u17B6\u1780\u17CB\u178A\u17C2\u179B\u1780\u17C6\u1796\u17BB\u1784\u1794\u17BE\u1780\u179A\u1794\u179F\u17CB\u1782\u178E\u1793\u17B8\u17A2\u17D2\u1793\u1780\u179F\u1798\u17D2\u179A\u17B6\u1794\u17CB\u1780\u17B6\u179A\u179F\u1784\u1794\u17D2\u179A\u17B6\u1780\u17CB\u179C\u17B7\u1789\u17D4"
        });
        const baseReturnArgs = {
          p_sale_id: body.saleId,
          p_cash_session_id: returnCashSessionId,
          p_reason: body.reason,
          p_fx_rate_snapshot: fxRateUsdToKhr,
          p_items: body.items,
          p_actor_user_id: req.auth.profile.id
        };
        let { data: returnId, error } = await adminClient.rpc("create_sales_return_atomic", {
          p_return_number: null,
          ...baseReturnArgs
        });
        if (error && error.code === "23502" && error.message?.includes("return_number")) {
          const fallbackReturnNumber = await nextDocNumber("SALES_RETURN");
          const retry = await adminClient.rpc("create_sales_return_atomic", {
            p_return_number: fallbackReturnNumber,
            ...baseReturnArgs
          });
          returnId = retry.data;
          error = retry.error;
        }
        if (error) throw mapPostgresError(error);
        const { data: createdReturn } = await adminClient.from("sales_returns").select("return_number").eq("id", returnId).maybeSingle();
        const returnNumber = createdReturn?.return_number ?? null;
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "SALE_RETURN_CREATED",
          module: "sales",
          recordId: String(returnId),
          afterValue: { returnNumber, ...body }
        });
        res.status(201).json({ ok: true, returnId, returnNumber });
      } catch (err) {
        next(err);
      }
    }
  );
  router.get(
    "/sale-voids",
    requireAuthAndPermission("pos.access"),
    async (_req, res, next) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient.from("sale_void_requests").select("*, sales(invoice_number, total_usd, status)").order("created_at", { ascending: false }).limit(100);
        if (error) throw mapPostgresError(error);
        res.json({ ok: true, voidRequests: data ?? [] });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/sales/:id/void-request",
    requireAuthAndPermission("sales.void"),
    async (req, res, next) => {
      try {
        const saleId = requireUuid(req.params.id);
        const body = parseWithAppError(saleVoidCreateSchema, req.body);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        const [{ data: sale, error: sErr }, { data: thresholds }] = await Promise.all([
          adminClient.from("sales").select("*").eq("id", saleId).maybeSingle(),
          adminClient.from("void_approval_thresholds").select("*").eq("transaction_type", "SALE_VOID").eq("is_active", true)
        ]);
        if (sErr) throw mapPostgresError(sErr);
        if (!sale) throw new AppError("NOT_FOUND");
        if (sale.status === "VOIDED") throw new AppError("SALE_ALREADY_VOIDED");
        const roleThreshold = (thresholds ?? []).find((t) => t.role_id === req.auth.profile.roleId) ?? (thresholds ?? []).find((t) => t.role_id === null);
        const evaluation = evaluateVoidThreshold({
          saleTotalUsd: Number(sale.total_usd),
          autoApproveMaxUsd: Number(roleThreshold?.auto_approve_max_usd ?? 0),
          requiresAdminAboveUsd: Number(roleThreshold?.requires_admin_above_usd ?? 50),
          actorRoleKey: req.auth.profile.roleKey
        });
        const voidNumber = `VOID-${(/* @__PURE__ */ new Date()).getUTCFullYear()}-${Date.now().toString().slice(-6)}`;
        const { data: voidReq, error: insErr } = await adminClient.from("sale_void_requests").insert({
          void_number: voidNumber,
          sale_id: saleId,
          reason: body.reason,
          sale_total_usd: Number(sale.total_usd),
          status: "PENDING_APPROVAL",
          requires_admin_approval: evaluation.requiresAdminApproval,
          requested_by: req.auth.profile.id
        }).select("*").single();
        if (insErr) throw mapPostgresError(insErr);
        let autoExecuted = false;
        if (evaluation.canAutoExecute) {
          const { error: execErr } = await adminClient.rpc("approve_or_execute_sale_void", {
            p_void_request_id: voidReq.id,
            p_actor_user_id: req.auth.profile.id,
            p_allow_auto_execute: true
          });
          if (execErr) throw mapPostgresError(execErr);
          autoExecuted = true;
        } else {
          await adminClient.from("sales").update({ status: "VOID_PENDING", updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", saleId);
        }
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: autoExecuted ? "SALE_VOIDED" : "SALE_VOID_REQUESTED",
          module: "sales",
          recordId: voidReq.id,
          afterValue: { voidNumber, saleId, autoExecuted, ...evaluation }
        });
        res.status(201).json({
          ok: true,
          voidRequest: voidReq,
          autoExecuted,
          requiresAdminApproval: evaluation.requiresAdminApproval
        });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/sale-voids/:id/approve",
    requireAuthAndPermission("sales.void"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        await assertNoActiveModeALock();
        const adminClient = createServerAdminSupabaseClient();
        const { data: voidReq, error: exErr } = await adminClient.from("sale_void_requests").select("*").eq("id", id).maybeSingle();
        if (exErr) throw mapPostgresError(exErr);
        if (!voidReq) throw new AppError("NOT_FOUND");
        if (voidReq.requires_admin_approval && req.auth.profile.roleKey !== "admin") {
          throw new AppError("AUTH_FORBIDDEN", {
            message: "Over-threshold sale void requests require Admin approval."
          });
        }
        const { error: rpcErr } = await adminClient.rpc("approve_or_execute_sale_void", {
          p_void_request_id: id,
          p_actor_user_id: req.auth.profile.id,
          p_allow_auto_execute: false
        });
        if (rpcErr) throw mapPostgresError(rpcErr);
        await writeSalesAudit({
          actorUserId: req.auth.profile.id,
          actorEmail: req.auth.profile.email ?? req.auth.profile.username,
          event: "SALE_VOID_APPROVED",
          module: "sales",
          recordId: id,
          afterValue: { saleId: voidReq.sale_id }
        });
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  router.post(
    "/sale-voids/:id/reject",
    requireAuthAndPermission("sales.void"),
    async (req, res, next) => {
      try {
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(saleVoidDecisionSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const { data: existing } = await adminClient.from("sale_void_requests").select("*").eq("id", id).maybeSingle();
        if (!existing) throw new AppError("NOT_FOUND");
        if (existing.requested_by === req.auth.profile.id) {
          throw new AppError("SELF_APPROVAL_FORBIDDEN");
        }
        const { error: upErr } = await adminClient.from("sale_void_requests").update({
          status: "REJECTED",
          approved_by: req.auth.profile.id,
          approved_at: (/* @__PURE__ */ new Date()).toISOString(),
          rejection_reason: body.reason || null
        }).eq("id", id).eq("status", "PENDING_APPROVAL");
        if (upErr) throw mapPostgresError(upErr);
        const { data: sale } = await adminClient.from("sales").select("paid_usd, outstanding_usd").eq("id", existing.sale_id).single();
        const restoredStatus = Number(sale?.outstanding_usd ?? 0) <= 1e-3 ? "COMPLETED" : Number(sale?.paid_usd ?? 0) > 0 ? "PARTIAL_PAID" : "UNPAID";
        await adminClient.from("sales").update({ status: restoredStatus, updated_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", existing.sale_id);
        res.json({ ok: true });
      } catch (err) {
        next(err);
      }
    }
  );
  return router;
}

// src/server-app.ts
var HEALTH_DETAILS_CACHE_TTL_MS = 15e3;
var rbacEvaluateBodySchema = z4.object({
  roleKey: z4.enum(["admin", "manager", "cashier", "stock_keeper"]),
  permissionKey: z4.string().min(1),
  userOverride: z4.enum(["INHERIT", "ALLOW", "DENY"]).default("INHERIT")
});
function createApp() {
  const app2 = express();
  app2.disable("x-powered-by");
  app2.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Permitted-Cross-Domain-Policies", "none");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (process.env.NODE_ENV === "production") {
      res.setHeader("X-Frame-Options", "DENY");
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
      res.setHeader(
        "Content-Security-Policy",
        [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com data:",
          "img-src 'self' data: blob: https:",
          "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
          "object-src 'none'",
          "base-uri 'self'",
          "form-action 'self'",
          "frame-ancestors 'none'"
        ].join("; ")
      );
    }
    next();
  });
  const standardJsonParser = express.json({ limit: "1mb" });
  const uploadJsonParser = express.json({ limit: "12mb" });
  app2.use((req, res, next) => {
    if (req.path === "/api/files/upload" && req.method === "POST") {
      return uploadJsonParser(req, res, next);
    }
    return standardJsonParser(req, res, next);
  });
  app2.get("/api/health", (_req, res) => {
    res.json({
      status: "ok",
      service: "retailpro-api",
      phase: "phase-8-production-ready",
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    });
  });
  let cachedHealthDetails = null;
  app2.get(
    "/api/health/details",
    requireAuthAndPermission(),
    async (req, res) => {
      const bypassCache = req.query.refresh === "true" || process.env.VITEST === "true";
      const now = Date.now();
      if (!bypassCache && cachedHealthDetails && cachedHealthDetails.expiresAt > now) {
        res.json(cachedHealthDetails.payload);
        return;
      }
      const parsedEnv = serverEnvSchema.safeParse(process.env);
      const serverConfig = getServerSupabaseConfigStatus();
      const publicCfg = resolvePublicSupabaseFromRecord(process.env);
      const browserConfigured = Boolean(publicCfg.supabaseUrl && publicCfg.supabaseAnonKey);
      const serverConfigured = serverConfig.urlConfigured && serverConfig.anonKeyConfigured;
      let connected = false;
      let schemaReady = false;
      let phase3SchemaReady = false;
      let phase4SchemaReady = false;
      let phase5SchemaReady = false;
      let phase6SchemaReady = false;
      let phase7SchemaReady = false;
      let seeded = false;
      if (serverConfig.urlConfigured && serverConfig.serviceRoleConfigured) {
        try {
          const admin = createServerAdminSupabaseClient();
          const { error: authPingError } = await admin.auth.admin.listUsers({
            page: 1,
            perPage: 1
          });
          if (!authPingError) {
            connected = true;
          }
          const [
            { count, error: tableError },
            { error: phase3Err },
            { error: phase4SuppliersErr },
            { error: phase4PoErr },
            { error: phase4ReceiptsErr },
            { error: phase5CustErr },
            { error: phase5CashErr },
            { error: phase5SalesErr },
            { error: phase6PayErr },
            { error: phase6ExpErr },
            { error: phase6JeErr },
            { error: phase7LayoutErr },
            { error: phase7NotifErr },
            { error: phase7BackupErr }
          ] = await Promise.all([
            admin.from("roles").select("id", { count: "exact", head: true }),
            admin.from("products").select("id", { count: "exact", head: true }),
            admin.from("suppliers").select("id", { count: "exact", head: true }),
            admin.from("purchase_orders").select("id", { count: "exact", head: true }),
            admin.from("purchase_receipts").select("id", { count: "exact", head: true }),
            admin.from("customers").select("id", { count: "exact", head: true }),
            admin.from("cash_sessions").select("id", { count: "exact", head: true }),
            admin.from("sales").select("id", { count: "exact", head: true }),
            admin.from("payments").select("id", { count: "exact", head: true }),
            admin.from("expenses").select("id", { count: "exact", head: true }),
            admin.from("journal_entries").select("id", { count: "exact", head: true }),
            admin.from("dashboard_layouts").select("id", { count: "exact", head: true }),
            admin.from("notifications").select("id", { count: "exact", head: true }),
            admin.from("backup_records").select("id", { count: "exact", head: true })
          ]);
          if (!tableError) {
            schemaReady = true;
            seeded = (count ?? 0) >= 4;
          }
          if (!phase3Err) {
            phase3SchemaReady = true;
          }
          if (!phase4SuppliersErr && !phase4PoErr && !phase4ReceiptsErr) {
            phase4SchemaReady = true;
          }
          if (!phase5CustErr && !phase5CashErr && !phase5SalesErr) {
            phase5SchemaReady = true;
          }
          if (!phase6PayErr && !phase6ExpErr && !phase6JeErr) {
            phase6SchemaReady = true;
          }
          if (!phase7LayoutErr && !phase7NotifErr && !phase7BackupErr) {
            phase7SchemaReady = true;
          }
        } catch {
          connected = false;
        }
      }
      const payload = {
        status: "ok",
        service: "retailpro-api",
        phase: "phase-8-production-ready",
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        supabase: {
          browserConfigured,
          serverConfigured,
          serviceRoleConfigured: serverConfig.serviceRoleConfigured,
          connected,
          schemaReady,
          phase3SchemaReady,
          phase4SchemaReady,
          phase5SchemaReady,
          phase6SchemaReady,
          phase7SchemaReady,
          seeded
        },
        environment: {
          nodeEnv: parsedEnv.success ? parsedEnv.data.NODE_ENV : "development",
          defaultLocale: parsedEnv.success ? parsedEnv.data.VITE_DEFAULT_LOCALE : "km",
          defaultCurrency: parsedEnv.success ? parsedEnv.data.VITE_DEFAULT_CURRENCY : "USD"
        }
      };
      cachedHealthDetails = {
        payload,
        expiresAt: now + HEALTH_DETAILS_CACHE_TTL_MS
      };
      res.json(payload);
    }
  );
  app2.use("/api", createPhase2AuthRouter());
  app2.use("/api", createPhase3CatalogRouter());
  app2.use("/api", createPhase3InventoryRouter());
  app2.use("/api", createPhase4PurchasingRouter());
  app2.use("/api", createPhase5SalesRouter());
  app2.use("/api", createPhase6FinanceRouter());
  app2.use("/api", createPhase7ReportsRouter());
  app2.use("/api", createPhase7AdminRouter());
  app2.post(
    "/api/rbac/evaluate",
    requireAuthAndPermission(),
    (req, res, next) => {
      try {
        const body = parseWithAppError(rbacEvaluateBodySchema, req.body);
        const validPerm = PERMISSION_CATALOG.some((p) => p.key === body.permissionKey);
        if (!validPerm) {
          throw new AppError("VALIDATION_FAILED", {
            details: { permissionKey: ["Unknown permission key"] }
          });
        }
        const rolePermissions = DEFAULT_ROLE_PERMISSIONS[body.roleKey];
        const overrides = body.userOverride === "INHERIT" ? [] : [
          {
            permissionKey: body.permissionKey,
            effect: body.userOverride
          }
        ];
        const result = evaluatePermission(
          rolePermissions,
          overrides,
          body.permissionKey
        );
        res.json({ ok: true, result });
      } catch (error) {
        next(error);
      }
    }
  );
  app2.use((err, req, res, _next) => {
    const appErr = normalizeUnknownError(err);
    const localeResult = localeSchema.safeParse(req.headers["x-locale"]);
    const locale = localeResult.success ? localeResult.data : "km";
    const logFn = appErr.httpStatus >= 500 ? logger.error : appErr.httpStatus === 429 ? logger.warn : logger.info;
    logFn("api", appErr.code, {
      path: req.path,
      method: req.method,
      status: appErr.httpStatus,
      category: appErr.category
    });
    res.status(appErr.httpStatus).json(appErr.toPublicPayload(locale));
  });
  return app2;
}

// src/vercel-entry.ts
var app = createApp();
var vercel_entry_default = app;
export {
  vercel_entry_default as default
};
