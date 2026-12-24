import type { ReactNode } from 'react';
import { parseReleaseNotesBlocks } from '../shell/app-updater';

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = pattern.exec(text);
  let key = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      parts.push(
        <strong key={key++} className="updater-notes-strong">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      parts.push(
        <code key={key++} className="updater-notes-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      parts.push(token);
    }
    lastIndex = match.index + token.length;
    match = pattern.exec(text);
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

interface ReleaseNotesViewProps {
  readonly notes: string;
  readonly className?: string;
}

export function ReleaseNotesView({ notes, className }: ReleaseNotesViewProps) {
  const blocks = parseReleaseNotesBlocks(notes);
  if (blocks.length === 0) return null;

  return (
    <div className={className ? `updater-notes ${className}` : 'updater-notes'}>
      {blocks.map((block, index) => {
        if (block.kind === 'heading') {
          return (
            <div key={index} className="updater-notes-heading">
              {renderInline(block.text)}
            </div>
          );
        }
        if (block.kind === 'list') {
          return (
            <ul key={index} className="updater-notes-list">
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex}>{renderInline(item)}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={index} className="updater-notes-p">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
