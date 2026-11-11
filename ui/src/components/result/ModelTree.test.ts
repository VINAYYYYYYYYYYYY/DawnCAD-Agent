import { describe, expect, it } from 'vitest';
import { modelNodes, parameterError } from './ModelTree';
import { selectionCount, useSelection } from '../../state/selection';

describe('model tree', () => {
  it('preserves components, steps and assembly operations', () => {
    const root = modelNodes({ components: [{ name: 'plate', steps: [{ op: 'sketch', profile: 'circle', diameter: 8 }, { op: 'extrude', length: 4 }] }], assembly: [{ op: 'place', component: 'plate' }] });
    expect(root.children[0]?.children.map((n) => n.label)).toEqual(['Sketch circle ⌀8', 'Extrude 4']);
    expect(root.children[1]?.label).toBe('Place plate at (0, 0, 0 mm)');
  });
  it('validates dimensions, coordinates and angles', () => {
    expect(parameterError('width', '0')).not.toBeNull();
    expect(parameterError('width', '5001')).not.toBeNull();
    expect(parameterError('width', '0.001')).toBeNull();
    expect(parameterError('x', '-10')).toBeNull();
    expect(parameterError('angle', '361')).not.toBeNull();
    expect(parameterError('length', 'NaN')).not.toBeNull();
  });
  it('exports a selection count', () => {
    useSelection.getState().select({ designId: 'd', id: 'component-0', kind: 'component' });
    expect(selectionCount(useSelection.getState())).toBe(1);
    useSelection.getState().select(null);
    expect(selectionCount(useSelection.getState())).toBe(0);
  });
});
