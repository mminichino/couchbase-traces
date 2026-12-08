export interface Position {
  column: number;
  line: number;
  offset: number;
}

export interface Span {
  start: Position;
  end: Position;
}

export interface NodeField {
  field: string | '<implicit>';
  fieldLocation: null | Span;
}

export interface NodeTerm extends NodeField {
  boost?: null | number;
  prefix: null | string;
  quoted: boolean;
  regex: boolean;
  similarity?: null | number;
  proximity?: null | number;
  term: string;
  termLocation: Span;
}

export interface NodeRangedTerm extends NodeField {
  inclusive: 'both' | 'none' | 'left' | 'right';
  term_max: string;
  term_min: string;
}

export type Node = NodeTerm | NodeRangedTerm;

export type Operator =
  | '<implicit>'
  | 'NOT'
  | 'OR'
  | 'AND'
  | 'AND NOT'
  | 'OR NOT'
  | '&&'
  | '||';

export interface ASTField {
  field?: string;
  fieldLocation?: null | Span;
  parenthesized?: boolean;
}

export interface LeftOnlyAST extends ASTField {
  left: AST | Node;
  start?: Operator | undefined;
}

export interface BinaryAST extends ASTField {
  left: AST | Node;
  operator: Operator;
  right: AST | Node;
  start?: Operator | undefined;
}

export type AST = LeftOnlyAST | BinaryAST;
