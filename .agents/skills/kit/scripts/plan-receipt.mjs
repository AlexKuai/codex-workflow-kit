// Masking each quote with one character keeps the original source offsets intact.
// Only standalone inline assignments with simple XML names and literal values qualify.
const inlineAttribute = /(?<![\\\x60])\x60(?:[A-Za-z_][\w.-]*:)?[A-Za-z_][\w.-]*="[A-Za-z0-9_.:/#-]+"\x60(?!\x60)/g;
const wholeFence = /^[ \t\r\n]*\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}[ \t\r\n]*$/i;

// JSON.parse keeps the last member with a repeated name. Check the validated
// source, including escaped key spellings, before accepting a review verdict.
function parseUnique(text) {
  const value = JSON.parse(text);
  const objects = [];
  const tokens = /"(?:\\.|[^"\\])*"([ \t\r\n]*:)?|[{}]/g;
  for (const token of text.matchAll(tokens)) {
    if (token[0] === '{') objects.push(new Set());
    else if (token[0] === '}') objects.pop();
    else if (token[1]) {
      const key = JSON.parse(token[0].slice(0, -token[1].length));
      const keys = objects.at(-1);
      if (keys.has(key)) throw Object.assign(Error('计划评审回执中存在重复 JSON 字段。'), { code: 'KIT_INVALID_PLAN_RECEIPT' });
      keys.add(key);
    }
  }
  return value;
}

function tryJson(text) {
  try {
    return parseUnique(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function markdownRange(source) {
  const tokens = /"(?:\\.|[^"\\])*"([ \t\r\n]*:)?|[{}\[\]]/gs;
  let depth = 0;
  let range;
  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    if (token[0] === '{' || token[0] === '[') depth++;
    else if (token[0] === '}' || token[0] === ']') depth--;
    else if (depth === 1 && token[1] && tryJson(token[0].slice(0, -token[1].length)) === 'markdown') {
      const value = tokens.exec(source);
      if (range || !value || !value[0].startsWith('"') || value[1]) return;
      range = [value.index, tokens.lastIndex];
    }
  }
  return range;
}

function repairMarkdown(source) {
  const masked = source.replace(inlineAttribute, match => match.replaceAll('"', "'"));
  if (masked === source) return;
  const range = markdownRange(masked);
  if (!range) return;
  const [start, end] = range;
  const markdown = source.slice(start, end).replace(inlineAttribute, match => match.replaceAll('"', '\\"'));
  return tryJson(source.slice(0, start) + markdown + source.slice(end));
}

export function parsePlanReceipt(text) {
  if (text == null || (typeof text === 'string' && !text.trim())) {
    throw Object.assign(Error('计划评审回执为空。'), { code: 'KIT_EMPTY_PLAN_RECEIPT' });
  }
  if (typeof text === 'string') {
    let report, syntaxError;
    try { return { report: parseUnique(text), repairs: [] }; }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      syntaxError = error;
    }

    const repairs = [];
    const fence = wholeFence.exec(text);
    const body = fence ? fence[1] : text;
    if (fence) {
      repairs.push('json-fence');
      report = tryJson(body);
      if (report !== undefined) return { report, repairs };
    }
    report = repairMarkdown(body);
    if (report !== undefined) return { report, repairs: [...repairs, 'markdown-xml-attribute-quotes'] };
    throw Object.assign(Error('计划评审回执格式错误，无法唯一还原 JSON。' + syntaxError.message, { cause: syntaxError }),
      { code: 'KIT_INVALID_PLAN_RECEIPT' });
  }
  throw Object.assign(Error('计划评审回执格式错误，无法唯一还原 JSON。'), { code: 'KIT_INVALID_PLAN_RECEIPT' });
}
