// One source file, as a codemod sees it: the syntax tree, a few answers about
// names and values, and the edits and report lines the codemod adds.
//
// An edit replaces a range of the original text, so everything a codemod does
// not name (formatting, comments, line endings) stays byte for byte. A value is
// known only where the code leaves no doubt: a name that is reassigned, comes
// from another package or is built at runtime has no answer, and the codemod
// reports the site instead of changing it.
//
// Two promises hold for every codemod, because they are kept here: an edit never
// drops or reorders code that runs (`replace`), and the file that comes out is
// as valid as the one that went in (`result`).
import { parse, parseExpression } from '@babel/parser';

/** The files a codemod reads: code, and OHIF's JSONC customizations. */
export const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|jsonc)$/;

const SKIPPED_KEYS = new Set([
  'type',
  'start',
  'end',
  'loc',
  'range',
  'extra',
  'errors',
  'comments',
  'tokens',
  'leadingComments',
  'innerComments',
  'trailingComments',
]);
const WRAPPERS = new Set([
  'ParenthesizedExpression',
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TypeCastExpression',
]);
const MEMBERS = new Set(['MemberExpression', 'OptionalMemberExpression']);
/** What does something when it runs, with `delete`. Reading a value does not count. */
const EFFECTS = [
  'CallExpression',
  'OptionalCallExpression',
  'NewExpression',
  'TaggedTemplateExpression',
  'AssignmentExpression',
  'UpdateExpression',
  'AwaitExpression',
  'YieldExpression',
];
/** What a JSONC file is made of. OHIF reads it as JSON5, which is data too. */
const DATA = new Set([
  'Program',
  'ObjectExpression',
  'ObjectProperty',
  'ArrayExpression',
  'StringLiteral',
  'NumericLiteral',
  'BooleanLiteral',
  'NullLiteral',
  'UnaryExpression',
  'Identifier',
]);
const FUNCTIONS = [
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
];
const FUNCTION_SCOPES = new Set([...FUNCTIONS, 'Program', 'StaticBlock', 'TSModuleBlock']);
const BLOCK_SCOPES = new Set([
  ...FUNCTION_SCOPES,
  'BlockStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'SwitchStatement',
]);
const SPACE_AND_COMMENTS = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*(?:\n|$))*`;

const isDataFile = file => file.endsWith('.jsonc');

function parseSource(file, text) {
  // Parentheses are nodes, so that the range of an expression includes its own.
  const options = { createParenthesizedExpressions: true };
  if (isDataFile(file)) {
    const body = [parseExpression(text, options)];
    return { type: 'Program', start: 0, end: text.length, body };
  }
  const typescript = /\.[cm]?tsx?$/.test(file);
  // A .ts file reads <T>value as a cast, so JSX is off there.
  const jsx = !typescript || file.endsWith('x');
  return parse(text, {
    ...options,
    sourceType: 'unambiguous',
    allowReturnOutsideFunction: true,
    allowUndeclaredExports: true,
    plugins: [typescript ? 'typescript' : 'flow', ...(jsx ? ['jsx'] : []), 'decorators-legacy'],
  }).program;
}

/** Whether the text of a data file is JSON apart from its comments. */
function isJson(text) {
  const json = parseExpression(text).comments.reduceRight(
    (rest, { start, end }) => `${rest.slice(0, start)} ${rest.slice(end)}`,
    text
  );
  try {
    JSON.parse(json);
    return true;
  } catch {
    return false;
  }
}

/** The expression inside parentheses, casts and `satisfies`. */
export function unwrap(node) {
  let current = node;
  while (current && WRAPPERS.has(current.type)) {
    current = current.expression;
  }
  return current ?? null;
}

/** The static name of an object, class or pattern key, or null. */
export function keyName(property) {
  const key = property?.key;
  if (key?.type === 'StringLiteral') {
    return key.value;
  }
  return key?.type === 'Identifier' && !property.computed ? key.name : null;
}

/** Whether only running the code tells the key of a property. */
const isComputed = property => Boolean(property.computed) && keyName(property) === null;

/** Whether an object literal has a property of one of these names. */
export const hasKey = (object, ...names) =>
  object.properties.some(property => names.includes(keyName(property)));

/** Whether a node ends the search for what holds a value: a property, a variable or a function. */
export const isHolder = ({ type }) =>
  type === 'ObjectProperty' || type === 'VariableDeclarator' || FUNCTION_SCOPES.has(type);

export const isMember = node => MEMBERS.has(node?.type);

export const isCall = node =>
  node?.type === 'CallExpression' || node?.type === 'OptionalCallExpression';

/** The static name of the member that `object.name` or `object['name']` reads, or null. */
export function memberName(node) {
  if (!isMember(node)) {
    return null;
  }
  if (node.computed) {
    return node.property.type === 'StringLiteral' ? node.property.value : null;
  }
  return node.property.name ?? null;
}

export class Source {
  /**
   * Throws an error when the text is not valid.
   *
   * @param {string} file The path; its extension chooses the syntax.
   * @param {string} text
   * @param {object} [options]
   * @param {(from: string, name: string, source: Source) => Exported | undefined} [options.exported]
   *   Finds the constant that an import names, in another file of the package.
   * @param {Source[]} [options.files] The files of the package, this one included.
   *
   * @typedef {{ source: Source, declaration: object }} Exported
   */
  constructor(file, text, { exported = () => undefined, files = [] } = {}) {
    this.file = file;
    this.text = text;
    this.exported = exported;
    this.files = files;
    this.edits = [];
    this.entries = [];
    this.flagged = new Set();
    this.parents = new Map();
    this.byType = new Map();
    /** Each declared identifier with its declaration, and the names of each scope. */
    this.declarations = new Map();
    this.scopes = new Map();
    this.#index(parseSource(file, text));
    const code = isDataFile(file) && [...this.byType.keys()].find(type => !DATA.has(type));
    if (code) {
      throw new SyntaxError(`a JSONC file holds data, and this one has a ${code}`);
    }
    /** What does something when it runs, in the order of the text, the outermost first. */
    this.effects = [
      ...this.all(...EFFECTS),
      ...this.all('UnaryExpression').filter(({ operator }) => operator === 'delete'),
    ].sort((a, b) => a.start - b.start || b.end - a.end);
    this.#collectDeclarations();
  }

  #index(program) {
    // A list, not recursion: a long chain of operators nests thousands deep.
    const pending = [program];
    while (pending.length > 0) {
      const node = pending.pop();
      const sameType = this.byType.get(node.type);
      if (sameType) {
        sameType.push(node);
      } else {
        this.byType.set(node.type, [node]);
      }
      const children = [];
      for (const key of Object.keys(node)) {
        if (SKIPPED_KEYS.has(key)) {
          continue;
        }
        const value = node[key];
        for (const child of Array.isArray(value) ? value : [value]) {
          if (child && typeof child.type === 'string' && typeof child.start === 'number') {
            this.parents.set(child, node);
            children.push(child);
          }
        }
      }
      pending.push(...children.reverse());
    }
  }

  // -------------------------------------------------------------------------
  // Nodes
  // -------------------------------------------------------------------------

  /** The nodes of these types, each type in the order of the text. */
  all(...types) {
    return types.flatMap(type => this.byType.get(type) ?? []);
  }

  parent(node) {
    return this.parents.get(node) ?? null;
  }

  /** The nearest node above this one that passes the test, or null. */
  ancestor(node, test) {
    let current = this.parent(node);
    while (current && !test(current)) {
      current = this.parent(current);
    }
    return current;
  }

  /** The node outside the parentheses and casts around this one, and its parent. */
  outside(node) {
    let current = node;
    let parent = this.parent(current);
    while (parent && WRAPPERS.has(parent.type)) {
      current = parent;
      parent = this.parent(current);
    }
    return { node: current, parent };
  }

  textOf(node) {
    return this.text.slice(node.start, node.end);
  }

  /** The effects in a node. */
  effectsOf({ start, end }) {
    return this.effects.filter(effect => effect.start >= start && effect.end <= end);
  }

  /** The string literals and templates without expressions, object keys included, with their text. */
  literals() {
    return [
      ...this.all('StringLiteral').map(node => [node, node.value]),
      ...this.all('TemplateLiteral')
        .filter(node => node.expressions.length === 0)
        .map(node => [node, node.quasis[0].value.cooked]),
    ].filter(([, value]) => typeof value === 'string');
  }

  /**
   * The property or the variable that a node is a part of the value of, within
   * the same function: `a: b ? node : c`, `a: merge(b, node)`, `const a = [node]`.
   */
  holder(node) {
    const holder = this.ancestor(node, isHolder);
    return FUNCTION_SCOPES.has(holder?.type) ? null : holder;
  }

  /** The name of the holder of a node, or null. */
  holderName(node) {
    const holder = this.holder(node);
    return keyName(holder) ?? holder?.id?.name ?? null;
  }

  /** Whether the value of a node reaches a node above it without a call that may change it. */
  reaches(node, above) {
    return this.ancestor(node, parent => parent === above || isCall(parent)) === above;
  }

  // -------------------------------------------------------------------------
  // Names and values
  // -------------------------------------------------------------------------

  #collectDeclarations() {
    const declare = (id, scope, details) => {
      const declaration = { id, ...details };
      const names = this.scopes.get(scope) ?? new Map();
      this.scopes.set(scope, names.set(id.name, [...(names.get(id.name) ?? []), declaration]));
      this.declarations.set(id, declaration);
    };
    const bind = (pattern, scope, details) => {
      switch (pattern?.type) {
        case 'Identifier':
          declare(pattern, scope, details);
          break;
        case 'AssignmentPattern':
          bind(pattern.left, scope, details);
          break;
        case 'RestElement':
          bind(pattern.argument, scope, { kind: 'rest' });
          break;
        case 'ArrayPattern':
          pattern.elements.forEach(element => bind(element, scope, { kind: 'element' }));
          break;
        case 'ObjectPattern':
          pattern.properties.forEach(property =>
            bind(property.value ?? property, scope, {
              kind: 'member',
              key: keyName(property),
              // Set when this is the only name the statement takes out.
              declarator: pattern.properties.length === 1 ? details.declarator : undefined,
            })
          );
          break;
        case 'TSParameterProperty':
          bind(pattern.parameter, scope, details);
          break;
        default:
      }
    };
    const scopeOf = (node, scopes) => this.ancestor(node, ({ type }) => scopes.has(type));

    for (const node of this.all('VariableDeclarator')) {
      const { kind } = this.parent(node);
      const scope = scopeOf(node, kind === 'var' ? FUNCTION_SCOPES : BLOCK_SCOPES);
      bind(node.id, scope, { kind, init: node.init, declarator: node });
    }
    for (const node of this.all(...FUNCTIONS)) {
      node.params.forEach(param => bind(param, node, { kind: 'param' }));
    }
    for (const node of this.all(
      'FunctionDeclaration',
      'TSDeclareFunction',
      'ClassDeclaration',
      'TSEnumDeclaration',
      'TSInterfaceDeclaration',
      'TSTypeAliasDeclaration'
    )) {
      bind(node.id, scopeOf(node, BLOCK_SCOPES), { kind: 'definition' });
    }
    for (const node of this.all('FunctionExpression', 'ClassExpression')) {
      bind(node.id, node, { kind: 'definition' });
    }
    for (const node of this.all('CatchClause')) {
      bind(node.param, node, { kind: 'param' });
    }
    for (const node of this.all(
      'ImportSpecifier',
      'ImportDefaultSpecifier',
      'ImportNamespaceSpecifier'
    )) {
      bind(node.local, this.all('Program')[0], {
        kind: 'import',
        from: this.parent(node).source.value,
        imported: node.imported?.name ?? node.imported?.value ?? null,
      });
    }
  }

  /** The declaration an identifier refers to; null for a global or a name its scope repeats. */
  resolve(identifier) {
    for (let scope = identifier; scope; scope = this.parent(scope)) {
      const found = this.scopes.get(scope)?.get(identifier.name);
      if (found) {
        return found.length === 1 ? found[0] : null;
      }
    }
    return null;
  }

  /** Whether no scope around an identifier declares its name. */
  isFree(identifier) {
    return !this.ancestor(identifier, node => this.scopes.get(node)?.has(identifier.name));
  }

  /** The identifiers of this name that stand for a value: no key, member or declaration. */
  uses(name) {
    return this.all('Identifier', 'JSXIdentifier').filter(
      node => node.name === name && !this.declarations.has(node) && !this.#isLabel(node)
    );
  }

  /** The uses of a declaration. */
  references(declaration) {
    return this.uses(declaration.id.name).filter(node => this.resolve(node) === declaration);
  }

  #isLabel(node) {
    const parent = this.parent(node);
    switch (parent?.type) {
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        return parent.property === node && !parent.computed;
      case 'ObjectProperty':
        // The key and the value of a shorthand are two nodes; the value counts.
        return parent.key === node && !parent.computed && parent.value !== node;
      case 'ObjectMethod':
      case 'ClassMethod':
      case 'ClassProperty':
      case 'ClassAccessorProperty':
      case 'TSPropertySignature':
      case 'TSMethodSignature':
      case 'TSEnumMember':
        return (parent.key ?? parent.id) === node && !parent.computed;
      case 'JSXAttribute':
      case 'JSXMemberExpression':
        return (parent.name ?? parent.property) === node;
      case 'TSQualifiedName':
        return parent.right === node;
      case 'ImportSpecifier':
      case 'PrivateName':
        return true;
      case 'ExportSpecifier':
        return parent.exported === node && parent.local !== node;
      case 'LabeledStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        return parent.label === node;
      default:
        return false;
    }
  }

  /** The declaration that the file exports under this name, or undefined. */
  exportOf(name) {
    const program = this.all('Program')[0];
    const renamed = this.all('ExportSpecifier').find(
      ({ exported }) => (exported.name ?? exported.value) === name
    );
    if (renamed) {
      return this.parent(renamed).source ? undefined : this.resolve(renamed.local);
    }
    const [declaration, ...others] = this.scopes.get(program)?.get(name) ?? [];
    const statement = declaration?.declarator && this.parent(declaration.declarator);
    return others.length === 0 && this.parent(statement)?.type === 'ExportNamedDeclaration'
      ? declaration
      : undefined;
  }

  /** The constant an identifier stands for, here or in the file it is imported from. */
  constant(identifier) {
    const declaration = this.resolve(identifier);
    if (declaration?.kind === 'const') {
      return { source: this, declaration };
    }
    const found =
      declaration?.kind === 'import' && declaration.imported
        ? this.exported(declaration.from, declaration.imported, this)
        : null;
    return found?.declaration.kind === 'const' ? found : null;
  }

  /** The object literal that an expression is, or that its constant holds, with its file. */
  object(expression) {
    const node = unwrap(expression);
    if (node?.type === 'ObjectExpression') {
      return { source: this, node };
    }
    const constant = node?.type === 'Identifier' ? this.constant(node) : null;
    const literal = constant?.source.constObject(constant.declaration);
    return literal ? { source: constant.source, node: literal } : null;
  }

  /** The object literal that a `const` of this file holds and nothing here writes to, or null. */
  constObject(declaration) {
    if (declaration?.kind !== 'const') {
      return null;
    }
    let value = unwrap(declaration.init);
    if (isCall(value) && this.textOf(value.callee) === 'Object.freeze') {
      value = unwrap(value.arguments[0]);
    }
    return value?.type === 'ObjectExpression' &&
      !this.references(declaration).some(reference => this.isWritten(reference))
      ? value
      : null;
  }

  /** What refers to the constant that an object literal is the value of, or a part of it. */
  usesOf(object) {
    const holder = this.holder(object);
    const constant =
      holder?.type === 'VariableDeclarator' ? this.declarations.get(holder.id) : null;
    return constant ? this.references(constant) : [];
  }

  /** The object literals of the file that take over an object literal with a spread. */
  takersOf(object) {
    return this.usesOf(object)
      .map(use => this.outside(use).parent)
      .filter(({ type }) => type === 'SpreadElement')
      .map(spread => this.parent(spread))
      .filter(({ type }) => type === 'ObjectExpression');
  }

  /**
   * Whether code changes the object that an expression gives: a member of it, at
   * any depth. With names: one of these members, or one that is not clear.
   */
  isWritten(expression, ...names) {
    const object = this.outside(expression);
    if (isCall(object.parent) && this.textOf(object.parent.callee) === 'Object.assign') {
      return object.parent.arguments[0] === object.node;
    }
    const member = memberName(object.parent);
    if (names.length > 0 && member !== null && !names.includes(member)) {
      return false;
    }
    let { node, parent } = object;
    while (isMember(parent) && parent.object === node) {
      ({ node, parent } = this.outside(parent));
    }
    const isTarget =
      (parent?.type === 'AssignmentExpression' && parent.left === node) ||
      parent?.type === 'UpdateExpression' ||
      (parent?.type === 'UnaryExpression' && parent.operator === 'delete');
    return isTarget && node !== object.node;
  }

  /** The property of an object literal, or null when it has none or a later spread may set it. */
  property(object, name) {
    for (const property of [...object.properties].reverse()) {
      if (property.type === 'SpreadElement' || isComputed(property)) {
        return null;
      }
      if (keyName(property) === name) {
        return property.type === 'ObjectProperty' ? property : null;
      }
    }
    return null;
  }

  /** The property of an object literal when nothing else in the literal can set the name. */
  only(object, name) {
    const [property, ...repeated] = object.properties.filter(entry => keyName(entry) === name);
    return repeated.length === 0 &&
      property?.type === 'ObjectProperty' &&
      !this.maySet(object, name)
      ? property
      : null;
  }

  /** Whether a spread or a computed key of an object literal sets this name, or may set it. */
  maySet(object, name, depth = 0) {
    return object.properties.some(property => {
      if (property.type !== 'SpreadElement') {
        return isComputed(property);
      }
      const spread = depth < 3 ? this.object(property.argument) : null;
      return (
        !spread || hasKey(spread.node, name) || spread.source.maySet(spread.node, name, depth + 1)
      );
    });
  }

  /** The text that an expression always gives, or null when the file does not settle it. */
  string(expression, depth = 0) {
    const node = unwrap(expression);
    if (!node || depth > 5) {
      return null;
    }
    if (node.type === 'StringLiteral') {
      return node.value;
    }
    if (node.type === 'TemplateLiteral') {
      const parts = node.quasis.flatMap((quasi, index) => [
        quasi.value.cooked,
        ...(index < node.expressions.length
          ? [this.string(node.expressions[index], depth + 1)]
          : []),
      ]);
      return parts.every(part => typeof part === 'string') ? parts.join('') : null;
    }
    if (node.type === 'Identifier') {
      const constant = this.constant(node);
      return constant ? constant.source.string(constant.declaration.init, depth + 1) : null;
    }
    const key = memberName(node);
    const object = key !== null && this.object(node.object);
    const property = object && object.source.property(object.node, key);
    return property ? object.source.string(property.value, depth + 1) : null;
  }

  /**
   * Whether an expression is the OHIF service of this name, as code gets it:
   * `displaySetService`, `services.displaySetService`, or another name for it
   * from `const { displaySetService: name } = servicesManager.services`.
   */
  isService(expression, service) {
    const name = this.serviceName(expression)?.replace(/^_/, '');
    return name?.toLowerCase() === service.toLowerCase();
  }

  /** The name an expression goes by: a member, or the member a variable was taken from. */
  serviceName(expression) {
    const node = unwrap(expression);
    if (node?.type === 'Identifier') {
      const declaration = this.resolve(node);
      return (declaration?.kind === 'member' && declaration.key) || node.name;
    }
    return memberName(node);
  }

  /**
   * The text of `test ? yes : no`: one of the two for a boolean, else the test in
   * place. Null in a data file, where only a boolean has an answer.
   */
  choice(expression, yes, no) {
    const test = unwrap(expression);
    if (test.type === 'BooleanLiteral') {
      return test.value ? yes : no;
    }
    if (isDataFile(this.file)) {
      return null;
    }
    const text = this.textOf(expression);
    const needsParentheses =
      !/^(?:Identifier|(?:Optional)?(?:Member|Call)Expression|(?:Parenthesized|Unary|Binary|Logical)Expression)$/.test(
        expression.type
      ) || text.includes('//');
    return `${needsParentheses ? `(${text})` : text} ? ${yes} : ${no}`;
  }

  // -------------------------------------------------------------------------
  // Edits and report lines
  // -------------------------------------------------------------------------

  /**
   * Replaces a range of the text. It returns false, and edits nothing, when
   * another edit overlaps the range, or when the new text does not have every
   * effect of the old one, in the same order. `dropsEffects` is for a caller that
   * has checked what goes.
   */
  replace(start, end, text, { dropsEffects = false } = {}) {
    const overlaps = this.edits.some(edit => start < edit.end && end > edit.start);
    if (overlaps || !(dropsEffects || this.#hasEffectsOf(start, end, text))) {
      return false;
    }
    this.edits.push({ start, end, text });
    return true;
  }

  #hasEffectsOf(start, end, text) {
    let done = start;
    let from = 0;
    return this.effectsOf({ start, end }).every(effect => {
      if (effect.start < done) {
        // Part of the text of the one before.
        return true;
      }
      const found = text.indexOf(this.textOf(effect), from);
      done = effect.end;
      from = found + effect.end - effect.start;
      return found !== -1;
    });
  }

  /** Makes a change of several edits: all of them, or none when one is refused. */
  atOnce(change) {
    const before = this.edits.length;
    const done = change();
    if (!done) {
      this.edits.length = before;
    }
    return done;
  }

  /** Replaces several ranges, or none of them. */
  replaceAll(changes) {
    return this.atOnce(() => changes.every(([start, end, text]) => this.replace(start, end, text)));
  }

  /** Replaces a string literal and keeps its quotes. */
  replaceString(node, value) {
    const quote = this.text[node.start];
    return this.replace(node.start, node.end, `${quote}${value}${quote}`);
  }

  /** A word in the quotes that the key of this property has, and so in " for JSON. */
  quoted(word, { key }) {
    const quote = key.type === 'StringLiteral' ? this.text[key.start] : "'";
    return `${quote}${word}${quote}`;
  }

  /** Puts another key and value in the place of those of a property. */
  replaceProperty({ key, value, start, end, shorthand }, name, text) {
    const newKey = key.type === 'StringLiteral' ? this.quoted(name, { key }) : name;
    return shorthand
      ? this.replace(start, end, `${newKey}: ${text}`)
      : this.replaceAll([
          [key.start, key.end, newKey],
          [value.start, value.end, text],
        ]);
  }

  /**
   * Renames the key of a property and keeps its value; a shorthand gets one.
   * False when the object has the key twice, or the new one already.
   */
  renameKey(property, name) {
    const { key } = property;
    const { properties } = this.parent(property);
    const taken = [keyName(property), name];
    if (properties.filter(entry => taken.includes(keyName(entry))).length > 1) {
      return false;
    }
    if (property.shorthand) {
      return this.replace(property.start, property.end, `${name}: ${key.name}`);
    }
    return key.type === 'StringLiteral'
      ? this.replaceString(key, name)
      : this.replace(key.start, key.end, name);
  }

  /**
   * Removes entries of an array or object literal, each with its comma and its
   * lines. False when that would change what stays: an array with a gap, [, a],
   * or a key that the object has twice.
   */
  removeEntries(list, entries) {
    const siblings = list.elements ?? list.properties;
    const removed = new Set(entries);
    const keyOf = ({ key }) => key && (key.value ?? this.textOf(key));
    const kept = new Set(siblings.filter(entry => entry && !removed.has(entry)).map(keyOf));
    if (siblings.includes(null) || entries.some(entry => entry.key && kept.has(keyOf(entry)))) {
      return false;
    }
    const inside = this.text.slice(list.start + 1, list.end - 1);
    if (siblings.every(entry => removed.has(entry)) && !/\/[/*]/.test(inside)) {
      return this.replace(list.start + 1, list.end - 1, '');
    }
    const ranges = [];
    for (let first = 0; first < siblings.length; first += 1) {
      if (!removed.has(siblings[first])) {
        continue;
      }
      let last = first;
      while (removed.has(siblings[last + 1])) {
        last += 1;
      }
      ranges.push(this.#entryRange(siblings, first, last));
      if (isDataFile(this.file) && siblings[first - 1] && !siblings[last + 1]) {
        // Data gets no trailing comma. (This range may already hold the comma.)
        const comma = this.#commaAfter(siblings[first - 1]);
        if (comma <= ranges.at(-1)[0]) {
          ranges.push([comma - 1, comma]);
        }
      }
      first = last;
    }
    return this.replaceAll(ranges.map(([start, end]) => [start, end, '']));
  }

  /**
   * As removeEntries, and takes the property that holds the literal along when
   * nothing is left in it. The empty literal stays where it still overrides what
   * a spread brings in, or where it is not the value of a property of this name.
   */
  removeWhole(list, entries, name) {
    const { parent: owner } = this.outside(list);
    const object = owner?.type === 'ObjectProperty' ? this.parent(owner) : null;
    const isEmptied = (list.elements ?? list.properties).length === entries.length;
    return isEmptied && object?.type === 'ObjectExpression' && this.only(object, name) === owner
      ? this.removeEntries(object, [owner])
      : this.removeEntries(list, entries);
  }

  /** Where the comma after an entry ends, or the entry when it has none. */
  #commaAfter(entry) {
    const comma = new RegExp(`${SPACE_AND_COMMENTS},`, 'y');
    comma.lastIndex = entry.end;
    return comma.test(this.text) ? comma.lastIndex : entry.end;
  }

  // The range to delete for the neighbours first..last: whole lines when they
  // stand on lines of their own, else the entries and one comma. A comment on
  // a line of its own above them stays; it may introduce what follows.
  #entryRange(siblings, first, last) {
    const { start } = siblings[first];
    const comma = this.#commaAfter(siblings[last]);
    const end = comma + /^[ \t]*/.exec(this.text.slice(comma))[0].length;
    const lineStart = this.text.lastIndexOf('\n', start - 1) + 1;
    const startsLine = this.text.slice(lineStart, start).trim() === '';
    const newline = this.text.indexOf('\n', end);
    const rest = this.text.slice(end, newline === -1 ? undefined : newline).trim();
    if (startsLine && newline !== -1 && /^(?:\/\/.*|\/\*(?:(?!\*\/).)*\*\/)?$/.test(rest)) {
      return [lineStart, newline + 1];
    }
    if (siblings[last + 1]) {
      return [start, end];
    }
    if (startsLine) {
      return [lineStart, end];
    }
    return siblings[first - 1]
      ? [this.#commaAfter(siblings[first - 1]) - 1, siblings[last].end]
      : [start, end];
  }

  /** Removes a statement of a list, with its lines and the comment right on top of it. */
  removeStatement(node, options) {
    const { body, consequent } = this.parent(node);
    if (![body, consequent].some(list => Array.isArray(list) && list.includes(node))) {
      // `if (a) b();` would run the next statement instead.
      return false;
    }
    let { start } = node;
    for (const comment of [...(node.leadingComments ?? [])].reverse()) {
      // A comment at the top of the file is about the file.
      if (
        this.text.slice(0, comment.start).trim() === '' ||
        !/^[^\S\n]*\n?[^\S\n]*$/.test(this.text.slice(comment.end, start))
      ) {
        break;
      }
      ({ start } = comment);
    }
    const lineStart = this.text.lastIndexOf('\n', start - 1) + 1;
    const rest = /[^\S\n]*(?:\n|$)/y;
    rest.lastIndex = node.end;
    if (this.text.slice(lineStart, start).trim() !== '' || !rest.test(this.text)) {
      return this.replace(start, node.end, '', options);
    }
    // Of the blank lines above and below, one stays.
    const blank = /[^\S\n]*\n/y;
    blank.lastIndex = rest.lastIndex;
    const above = this.text.slice(0, lineStart);
    const isBetweenBlanks = (above === '' || /\n[^\S\n]*\n$/.test(above)) && blank.test(this.text);
    return this.replace(lineStart, isBetweenBlanks ? blank.lastIndex : rest.lastIndex, '', options);
  }

  /**
   * Removes a declaration whose last use went with the edits so far: a named
   * import, or a `const` alone in its statement that only names a literal or a
   * member of something. The names it read may go next.
   */
  removeUnused(declaration) {
    const references = declaration ? this.references(declaration) : [];
    if (references.length === 0 || !references.every(reference => this.isEdited(reference))) {
      return false;
    }
    if (declaration.kind === 'import') {
      const specifier = this.parent(declaration.id);
      return specifier.type === 'ImportSpecifier' && this.#removeImport(specifier, declaration);
    }
    const { declarator, kind } = declaration;
    const statement = declarator && this.parent(declarator);
    const value = unwrap(declarator?.init);
    if (
      kind === 'param' ||
      statement?.declarations.length !== 1 ||
      this.parent(statement).type === 'ExportNamedDeclaration' ||
      !(value?.type === 'ObjectExpression' || value?.type === 'Identifier' || isMember(value)) ||
      !this.removeStatement(statement)
    ) {
      return false;
    }
    let owner = value;
    while (isMember(owner)) {
      owner = unwrap(owner.object);
    }
    if (owner.type === 'Identifier') {
      this.removeUnused(this.resolve(owner));
    }
    return true;
  }

  #removeImport(specifier, { from, imported }) {
    const statement = this.parent(specifier);
    const { specifiers } = statement;
    if (specifiers.length === 1) {
      // The import also runs the other file. It goes when that one only declares.
      const other = from.startsWith('.') ? this.exported(from, imported, this)?.source : null;
      const onlyDeclares =
        other?.effects.length === 0 && other.all('Program')[0].body.every(({ source }) => !source);
      return onlyDeclares && this.removeStatement(statement);
    }
    const index = specifiers.indexOf(specifier);
    if (specifiers[index + 1]) {
      return this.replace(specifier.start, specifiers[index + 1].start, '');
    }
    // `import name, { one }` would keep an empty pair of braces.
    return (
      specifiers[index - 1].type === 'ImportSpecifier' &&
      this.replace(specifiers[index - 1].end, specifier.end, '')
    );
  }

  /** Whether an edit already took out or replaced the whole node. */
  isEdited(node) {
    return this.edits.some(edit => edit.start <= node.start && edit.end >= node.end);
  }

  /** Reports a change that an edit makes. */
  rewrote(node, message) {
    this.entries.push({ kind: 'rewrite', at: node.start, message });
  }

  /** Reports a site that a person has to change. The first report of a node is the one that stays. */
  flag(node, message) {
    if (!this.flagged.has(node)) {
      this.flagged.add(node);
      this.entries.push({ kind: 'flag', at: node.start, message });
    }
  }

  /**
   * The migrated file: its text, and the lines to report. When the edits would
   * break the file they are left out, and their sites are for a person.
   */
  result() {
    const text = this.#output();
    const entries = this.#report();
    if (text === this.text || this.#isValid(text)) {
      return { path: this.file, text, entries };
    }
    return {
      path: this.file,
      text: this.text,
      entries: entries.map(entry => ({
        ...entry,
        kind: 'flag',
        newLine: entry.line,
        message: `${entry.message} (left as it is: the edited file would not be valid)`,
      })),
    };
  }

  /** Whether the edited text parses, and is JSON when the file was. */
  #isValid(text) {
    try {
      new Source(this.file, text);
      return !isDataFile(this.file) || !isJson(this.text) || isJson(text);
    } catch {
      return false;
    }
  }

  /** The text with every edit applied. */
  #output() {
    let result = '';
    let from = 0;
    for (const edit of [...this.edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
      result += this.text.slice(from, edit.start) + edit.text;
      from = edit.end;
    }
    return result + this.text.slice(from);
  }

  /**
   * The report lines in the order of the text, one per site. `line` is the
   * line in the file as it is; `newLine` the line once the edits are written.
   * A flag on text that an edit replaced is dropped: the site is gone.
   */
  #report() {
    const gone = at => this.edits.some(edit => edit.start <= at && at < edit.end);
    const seen = new Set();
    return this.entries
      .filter(({ kind, at }) => kind === 'rewrite' || !gone(at))
      .sort((a, b) => a.at - b.at)
      .map(({ kind, at, message }) => {
        const line = countNewlines(this.text.slice(0, at)) + 1;
        return { kind, message, line, newLine: line + this.#linesAddedBefore(at) };
      })
      .filter(({ kind, line, message }) => {
        const key = `${kind}:${line}:${message}`;
        return !seen.has(key) && seen.add(key);
      });
  }

  #linesAddedBefore(at) {
    return this.edits.reduce((added, { start, end, text }) => {
      if (start >= at) {
        return added;
      }
      const removed = countNewlines(this.text.slice(start, Math.min(end, at)));
      return added - removed + (end <= at ? countNewlines(text) : 0);
    }, 0);
  }
}

function countNewlines(text) {
  return text.split('\n').length - 1;
}
