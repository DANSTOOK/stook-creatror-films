import type { ProjectState } from '@shared/types';
import { cutPlan, transcriptOf, type CutPlan } from './transcript';

/**
 * Filler words out of a talking clip - the "eh", "em", "um" and "uh" between
 * the words that matter - found in its captions, which know when each word
 * was said, as Descript's and CapCut's "remove filler words" do. The words'
 * moments are cut out of the clip (and its linked sound), what follows
 * closing up, and the words leave the captions' text; the captions follow
 * the edit as they always do (captions/follow.ts). Only sounds that are
 * never words are taken: "este", "like" or "so" can be words, and stay.
 *
 * All this file decides now is WHICH words. Where they are, what cutting
 * them means in frames and what the captions read afterwards is
 * edit/transcript.ts, which the text editor uses with a person's own
 * choice in place of the rule below - the same cut, chosen differently.
 */

const FILLERS = new Set([
  // Spanish
  'eh', 'ehh', 'ehhh', 'ehm', 'ehmm', 'em', 'emm', 'emmm', 'mm', 'mmm', 'mmmm', 'hmm', 'hm', 'ah', 'ahh', 'ahm', 'mhm',
  // English
  'um', 'umm', 'ummm', 'uh', 'uhh', 'uhm', 'uhmm', 'er', 'erm', 'ehrm',
]);

/** A word, bare: lower case, without punctuation around it. */
const bare = (text: string): string => text.toLocaleLowerCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');

export const isFiller = (text: string): boolean => FILLERS.has(bare(text));

/** The fillers said in clip `clipId`, from the captions that follow it. */
export function fillerPlan(project: ProjectState, clipId: string): CutPlan {
  const keys = new Set(transcriptOf(project, clipId).filter((word) => isFiller(word.text)).map((word) => word.key));
  return cutPlan(project, clipId, keys);
}
