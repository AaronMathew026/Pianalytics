import { Lightbulb } from 'lucide-react';
import type { ReactNode } from 'react';
import { barsWord, handsWord, type Step } from './steps';

/** One line on where we are, one on what to do, and the course's tip. */
export function StepHead({ step, title, children }: { step: Step; title: string; children: ReactNode }) {
  return (
    <div className="step-head pop-in" key={step.id}>
      <h2>{title}</h2>
      <span className="where">
        {barsWord(step.firstBar, step.lastBar)}
        {step.hands !== 'both' && `, ${handsWord(step.hands)}`}
      </span>
      <p>{children}</p>
      {step.tip && (
        <p className="tip">
          <Lightbulb aria-hidden="true" />
          {step.tip}
        </p>
      )}
    </div>
  );
}
