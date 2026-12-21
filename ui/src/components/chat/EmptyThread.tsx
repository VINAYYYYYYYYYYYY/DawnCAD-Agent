import { ArrowUpRight } from 'lucide-react';

import { SunMark } from '../shared/BrandMarks';

export interface StarterPrompt {
  tag: string;
  title: string;
  detail: string;
  prompt: string;
}

export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  {
    tag: 'Bracket',
    title: 'Size an L-bracket',
    detail: 'A 200 N bracket with two ⌀8 mm mounting holes.',
    prompt:
      'Size an L-bracket for a 200 N downward load, 60 mm wide, 45 mm tall, 40 mm deep, 6 mm wall, with two ⌀8 mm mounting holes. State assumptions.',
  },
  {
    tag: 'Shaft',
    title: 'Stepped shaft',
    detail: 'Three diameters with a 1 mm shoulder relief.',
    prompt:
      'Design a stepped shaft with a 12 mm input section, a 20 mm bearing seat and a 10 mm output, 120 mm overall. Include a 1 mm shoulder relief.',
  },
  {
    tag: 'Enclosure',
    title: 'Housing envelope',
    detail: 'Walls, a lid and four M3 bosses.',
    prompt:
      'Give me a 120 × 80 × 55 mm housing envelope with 4 mm walls, a 3 mm lid, and four M3 bosses. Report the measured envelope and volume.',
  },
  {
    tag: 'Export',
    title: 'STEP hand-off',
    detail: 'List the real artifacts and export formats.',
    prompt:
      'Take the current design and prepare it for STEP hand-off. List the artifacts and the exact export formats the backend supports.',
  },
];

export interface EmptyThreadProps {
  onUsePrompt?: ((prompt: string) => void) | undefined;
}

/**
 * The empty conversation: Dawn mark, calm engineering lead and four starter
 * specifications that fill the composer without spending a turn.
 */
export function EmptyThread({ onUsePrompt }: EmptyThreadProps) {
  return (
    <div className="chat-empty">
      <div className="chat-empty__center">
        <div className="chat-empty__hero">
          <span className="chat-empty__badge" aria-hidden="true">
            <SunMark size={26} className="chat-empty__sun" />
            <span className="chat-empty__badge-bar" />
          </span>
          <span className="chat-empty__eyebrow">
            <span className="chat-empty__eyebrow-dot" aria-hidden="true" />
            CAD AGENT
          </span>
          <h2 className="chat-empty__title">How can I help?</h2>
          <p className="chat-empty__text">
            Describe a part, a tolerance, or a CAD hand-off. A drawing appears when a CAD tool has
            built something.
          </p>
        </div>
        <div className="chat-suggestions">
          {STARTER_PROMPTS.map((starter) => (
            <button
              key={starter.title}
              type="button"
              className="chat-suggestion"
              data-category={starter.tag.toLowerCase()}
              onClick={() => onUsePrompt?.(starter.prompt)}
            >
              <span className="chat-suggestion__top">
                <span className="chat-suggestion__tag">{starter.tag}</span>
                <ArrowUpRight className="chat-suggestion__arrow" size={14} strokeWidth={1.75} aria-hidden="true" />
              </span>
              <span className="chat-suggestion__title">{starter.title}</span>
              <span className="chat-suggestion__detail">{starter.detail}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="chat-empty__status" role="status">
        <span className="chat-empty__status-dot" aria-hidden="true" />
        <span>Workspace clean · No geometry in memory</span>
      </div>
    </div>
  );
}
