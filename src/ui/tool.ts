/** Canvas tools: select, scale, pan, creation tools, and the multi-click pen tool. */
export type Tool =
  | 'select'
  | 'scale'
  | 'pan'
  | 'rectangle'
  | 'ellipse'
  /** v36.7: the Shapes flyout tool — draws whichever ShapeKind is active. */
  | 'shape'
  | 'line'
  | 'frame'
  | 'text'
  | 'pen';
