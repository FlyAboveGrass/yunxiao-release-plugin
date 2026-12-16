const fail = (message) => { throw new Error(message); };

// 正则使用原始 pattern 与 JavaScript replacement，不接受静默回退到当前分支。
export const normalizeBranchRule = (value, label) => {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.pattern !== 'string' || !value.pattern
    || typeof value.replacement !== 'string'
    || Object.keys(value).some((key) => !['pattern', 'replacement'].includes(key))) {
    fail(`${label} 必须是分支名或 { pattern, replacement }`);
  }
  try { new RegExp(value.pattern); } catch { fail(`${label}.pattern 不是有效正则`); }
  return { pattern: value.pattern, replacement: value.replacement };
};

export const resolveEnvironmentBranch = (rule, sourceBranch) => {
  if (typeof rule === 'string') return rule;
  const pattern = new RegExp(rule.pattern);
  if (!pattern.test(sourceBranch)) fail(`目标分支正则未匹配当前分支: ${sourceBranch}`);
  return sourceBranch.replace(pattern, rule.replacement);
};
