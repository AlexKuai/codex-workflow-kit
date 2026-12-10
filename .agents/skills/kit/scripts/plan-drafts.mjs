import { isDeepStrictEqual } from 'node:util';

// Replacement text is literal. Edits must identify one occurrence apiece and
// the whole batch is checked in memory before publishing the changed body.
export function editBody(body, input) {
  if (input.markdown !== undefined) {
    if (input.edits !== undefined || typeof input.markdown !== 'string') throw Error('草稿正文和局部 edits 只能提供一项');
    return input.markdown;
  }
  if (!Array.isArray(input.edits) || !input.edits.length) throw Error('需要草稿正文或至少一处局部修改');
  for (const edit of input.edits) {
    if (typeof edit?.oldText !== 'string' || !edit.oldText || typeof edit.newText !== 'string') {
      throw Error('局部修改需要非空 oldText 和文本 newText');
    }
    const start = body.indexOf(edit.oldText);
    if (start < 0 || body.indexOf(edit.oldText, start + 1) >= 0) throw Error('草稿中的 oldText 必须恰好匹配一处');
    body = body.slice(0, start) + edit.newText + body.slice(start + edit.oldText.length);
  }
  return body;
}

export function draftCredentials(draft) {
  const { taskId, draftRevision, baseVersion, draftId } = draft;
  return { taskId, draftRevision, baseVersion, draftId };
}

export function matchesDraft(input, draft) {
  return !!draft && input.taskId === draft.taskId && input.draftRevision === draft.draftRevision &&
    input.baseVersion === draft.baseVersion && (input.draftId === undefined || input.draftId === draft.draftId);
}

export function savePayload(input) {
  const { taskId, draftRevision, baseVersion, draftId, fromDraft, ...payload } = input;
  if (fromDraft !== undefined && typeof fromDraft !== 'boolean') throw Error('fromDraft 必须为布尔值');
  if (fromDraft && payload.markdown !== undefined) throw Error('fromDraft 与内联 markdown 只能选择一项');
  if (payload.awaitingInput !== undefined) {
    const material = payload.awaitingInput;
    const hasText = value => typeof value === 'string' && value.trim().length > 0;
    if (!hasText(material?.request) || !hasText(material?.howToProvide) ||
        (material.alternative !== undefined && !hasText(material.alternative))) {
      throw Error('awaitingInput 需要 request 与 howToProvide 两段文字，可附 alternative');
    }
    payload.awaitingInput = { request: material.request, howToProvide: material.howToProvide,
      ...(material.alternative !== undefined && { alternative: material.alternative }) };
  }
  return payload;
}

// Omitted fields on retry select the durable copy. Explicit fields must match
// the original request, including its review decisions and goal.
export function confirmReplay(input, saved) {
  for (const [key, value] of Object.entries(savePayload(input))) {
    if (!isDeepStrictEqual(saved[key], value)) throw Error('草稿的保存内容与已暂存请求不同：' + key);
  }
}
