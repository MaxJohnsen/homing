import type { ModelProcessingData, ModelStatement } from '@/lib/model';

/** A space in the sidebar. A space whose parent you can't open sits at the top for you. */
export interface SpaceSummary {
  id: string;
  name: string;
  parentId: string | null;
  closed: boolean;
  /** Your personal space, at the top of your personal tree. */
  personal: boolean;
  /** In your personal tree, so only you have it. */
  private: boolean;
  /** Whether you're an admin of it. */
  admin: boolean;
  /** Archived, itself or with a space above it: finished, so folded away and out of everyday context. */
  archived?: boolean;
}

/** Someone who can open a space, directly or through a space above it. */
export interface SpaceMember {
  id: string;
  name: string;
  admin: boolean;
  /** Whether they're a member of this space itself. */
  member: boolean;
  /** The nearest space above whose members have access, if they're one of them. */
  through: string | null;
  you: boolean;
}

/** A space as its own screen shows it. */
export interface SpaceData extends SpaceSummary {
  /** The spaces above it that you can open, from the top down. */
  path: { id: string; name: string }[];
  /** Whether people in a space above it that you can't open have access too. */
  reachedFromAbove: boolean;
  members: SpaceMember[];
  /** Where you moved it from in your personal space, when you shared it from there. Only you see it. */
  movedFrom?: { id: string; name: string } | null;
  /**
   * When it was archived and by whom, or the space above it it was archived with. Someone you can't
   * see, or a space above you can't open, stays unnamed.
   */
  archive?: { at: string | null; by: string | null; you: boolean; with: { id: string; name: string } | null } | null;
  /** Whether Homing's model may process what's in it, and the model, if Homing has one. */
  modelProcessing?: ModelProcessingData | null;
  model?: ModelStatement | null;
}

/** What deleting a space takes with it, as you see it, or why it can't be deleted. */
export interface DeletionData {
  /** Why it can't be deleted, such as others being able to open it, or null when it can. */
  refused: string | null;
  /** How many spaces in it, pages, documents and tasks go with it. */
  spaces: number;
  pages: number;
  documents: number;
  tasks: number;
  /** The spaces you can open whose guidance includes its rules or one of its skills. */
  includedIn: { id: string; name: string }[];
  /** How many items you see elsewhere cite a source kept in it, and stay without it. */
  citedElsewhere: number;
}

/** Your personal space first, then the others in the order they were made. */
export function inOrder<T extends Pick<SpaceSummary, 'personal'>>(spaces: T[]): T[] {
  return [...spaces].sort((a, b) => Number(b.personal) - Number(a.personal));
}
