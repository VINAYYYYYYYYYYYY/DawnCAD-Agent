export interface StarterPrompt {
  title: string;
  detail: string;
  prompt: string;
}

export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  {
    title: 'Size an L-bracket',
    detail: 'A 200 N bracket with two ⌀8 mm mounting holes.',
    prompt:
      'Size an L-bracket for a 200 N downward load, 60 mm wide, 45 mm tall, 40 mm deep, 6 mm wall, with two ⌀8 mm mounting holes. State assumptions.',
  },
  {
    title: 'Stepped shaft',
    detail: 'Three diameters with a 1 mm shoulder relief.',
    prompt:
      'Design a stepped shaft with a 12 mm input section, a 20 mm bearing seat and a 10 mm output, 120 mm overall. Include a 1 mm shoulder relief.',
  },
  {
    title: 'Housing envelope',
    detail: 'Walls, a lid and four M3 bosses.',
    prompt:
      'Give me a 120 × 80 × 55 mm housing envelope with 4 mm walls, a 3 mm lid, and four M3 bosses. Report the measured envelope and volume.',
  },
  {
    title: 'STEP hand-off',
    detail: 'List the real artifacts and export formats.',
    prompt:
      'Take the current design and prepare it for STEP hand-off. List the artifacts and the exact export formats the backend supports.',
  },
];

export interface EmptyThreadProps {
  onUsePrompt?: ((prompt: string) => void) | undefined;
  cadProviderId?: string | null;
  onChooseCad?: (() => void) | undefined;
}

/**
 * The empty conversation: what Kala can do, four prompt starters that only
 * fill the composer, and the no-CAD hint (SPEC §5.3).
 */
export function EmptyThread({ onUsePrompt, cadProviderId = null, onChooseCad }: EmptyThreadProps) {
  return (
    <div className="chat-empty">
      <span className="chat-empty__mark" aria-hidden="true">
        K
      </span>
      <h2 className="chat-empty__title">How can I help?</h2>
      <p className="chat-empty__text">
        Describe a part, a tolerance, or a CAD hand-off. A drawing appears when a CAD tool has
        built something.
      </p>
      <div className="chat-suggestions">
        {STARTER_PROMPTS.map((starter) => (
          <button
            key={starter.title}
            type="button"
            className="chat-suggestion"
            onClick={() => onUsePrompt?.(starter.prompt)}
          >
            <span className="chat-suggestion__title">{starter.title}</span>
            <span className="chat-suggestion__detail">{starter.detail}</span>
          </button>
        ))}
      </div>
      {cadProviderId === null ? (
        <p className="chat-cad-hint">
          No CAD tool selected — design requests will ask you to choose one.
          {onChooseCad ? (
            <button type="button" className="chat-cad-hint__choose" onClick={onChooseCad}>
              Choose
            </button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
