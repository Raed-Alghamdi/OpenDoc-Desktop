import type { DocumentFormat, RenderArtifact, ReviewIssue } from './types';
import type { Language } from './language';

export interface TemplateDescriptor {
  /** Omitted by existing document templates. */
  documentFormat?: DocumentFormat;
  name: string;
  description: string;
  format: string;
  structure: string[];
}
/** See `templateHand` in the server: whether a new document from this template can be filled in by hand. */
export interface HandSupport {
  /** The content comes from a data file: its wording can be edited, but rows cannot be added or removed, nor calculated text. */
  data: boolean;
  /** The starter needs pictures placed in its source, which only an agent can do. */
  pictures: boolean;
  /** It has picture places that stay empty without an agent; the rest can be filled in. */
  picturePlaces: boolean;
  /** The data file holds sample dates and amounts, and the PDF says so: nobody but an agent can replace them. */
  sample: boolean;
}
/** Whether a person can finish a document from it by hand; the app offers that for no other template. */
export const canFillByHand = (hand: HandSupport) => !hand.pictures && !hand.sample;
export interface TemplateItem {
  id: string;
  descriptor: TemplateDescriptor;
  revision: string;
  /** Derived from the template's source text and declared direction. */
  language?: Language;
  /** When the template's files last changed, for sorting by last edited. */
  updatedAt?: string;
  /** Absent for a template that needs attention. */
  hand?: HandSupport;
  error?: string;
}

export interface TemplatePreview { artifact?: RenderArtifact; error?: string; issues?: ReviewIssue[] }
