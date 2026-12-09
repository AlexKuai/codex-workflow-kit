import { readReviewMaterial } from '../../.agents/skills/kit/scripts/review-materials.mjs';

export const reviewIndex = prompt => JSON.parse(prompt.split('\n\n').at(-1));

export function reviewText(prompt, section) {
  const { materials } = reviewIndex(prompt);
  let text = '', offset = 0;
  do {
    const page = readReviewMaterial(materials, section, offset);
    text += page.text;
    offset = page.nextOffset;
  } while (offset !== null);
  return text;
}
