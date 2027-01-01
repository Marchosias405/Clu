const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const ts = require('typescript');

// Once assigned, even a one-person team must use the revision-aware RPC.
// Inspect calls rather than comments, translations, or a claimed app version.
// Metro emits imported functions as (0, module.method)(...) on the web.
function callTarget(expression) {
  const callee = ts.skipParentheses(expression);
  if (ts.isBinaryExpression(callee) && callee.operatorToken.kind === ts.SyntaxKind.CommaToken) {
    return callTarget(callee.right);
  }
  return callee;
}

// Ask TypeScript to resolve lexical bindings in just this source or bundle.
// Never load dependencies from a served script or the current checkout.
function bindingChecker(tree) {
  const options = { allowJs: true, noLib: true, noResolve: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === tree.fileName ? tree : undefined;
  return ts.createProgram([tree.fileName], options, host).getTypeChecker();
}

// The panel passes the offer itself. Dispatch passes its ID, directly or
// through offer?.id. Neither a missing argument nor a placeholder is usable.
function isVariable(node) {
  return node && ts.isIdentifier(node) && node.text !== 'undefined';
}

function isOfferId(node) {
  return isVariable(node) || (node && ts.isPropertyAccessExpression(node) &&
    node.name.text === 'id' && isVariable(node.expression));
}

// Source dispatches inside a positive selector. Metro inverts that selector
// into a return immediately before dispatch. Match only those two shapes.
function hasTeamSelectors(call, action, checker) {
  const binding = checker.getSymbolAtLocation(action)?.valueDeclaration;
  // Android Metro lowers async functions to generators. Accept only a direct
  // yield in that function, never yield*, an assigned value or a nested call.
  const parent = call.parent;
  const yielded = ts.isYieldExpression(parent) && !parent.asteriskToken &&
    ts.findAncestor(parent, ts.isFunctionLike)?.asteriskToken;
  const statement = ts.isAwaitExpression(parent) || yielded ? parent.parent : parent;
  if (!binding || !ts.isExpressionStatement(statement)) return false;
  const block = statement.parent;
  if (!ts.isBlock(block)) return false;
  const previous = block.statements[block.statements.indexOf(statement) - 1];
  const inverted = previous && ts.isIfStatement(previous) && ts.isReturnStatement(previous.thenStatement) && !previous.elseStatement;
  const guard = inverted ? previous : block.parent;
  if (!ts.isIfStatement(guard) || (!inverted && guard.thenStatement !== block)) return false;

  const k = ts.SyntaxKind;
  let selectors = ts.skipParentheses(guard.expression);
  // Skip the optional request presence check: request && (...) or !request || ...
  if (ts.isBinaryExpression(selectors) && selectors.operatorToken.kind === (inverted ? k.BarBarToken : k.AmpersandAmpersandToken)) {
    const left = ts.skipParentheses(selectors.left);
    const present = inverted ? ts.isPrefixUnaryExpression(left) && left.operator === k.ExclamationToken && isVariable(left.operand) : isVariable(left);
    if (!present) return false;
    selectors = selectors.right;
  }
  function includes(node, label) {
    node = ts.skipParentheses(node);
    if (!ts.isBinaryExpression(node)) return false;
    const operator = node.operatorToken.kind;
    if (operator === (inverted ? k.AmpersandAmpersandToken : k.BarBarToken)) {
      return includes(node.left, label) || includes(node.right, label);
    }
    if (operator !== (inverted ? k.ExclamationEqualsEqualsToken : k.EqualsEqualsEqualsToken)) return false;
    const [literal, value] = ts.isStringLiteralLike(node.left) ? [node.left, node.right] : [node.right, node.left];
    return ts.isStringLiteralLike(literal) && literal.text === label && isVariable(value) &&
      checker.getSymbolAtLocation(value)?.valueDeclaration === binding;
  }
  return includes(selectors, 'complete') && includes(selectors, 'leave');
}

function checkTeamClient(files) {
  let rpc = false, cancel = false, dispatch = false;
  const reads = new Set(), complete = new Set(), leave = new Set();
  for (const [file, source] of Object.entries(files)) {
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    assert.equal(tree.parseDiagnostics.length, 0, 'Cannot verify team support in ' + file);
    let checker;
    function visit(node) {
      if (ts.isPropertyAccessExpression(node)) reads.add(node.name.text);
      if (ts.isCallExpression(node)) {
        const target = callTarget(node.expression);
        const name = ts.isPropertyAccessExpression(target) ? target.name.text : target.text;
        const [first, second, action, offerId] = node.arguments;
        const literal = first && ts.isStringLiteralLike(first) ? first.text : null;
        if (name === 'rpc' && literal === 'change_request_team' && second && ts.isObjectLiteralExpression(second)) {
          const keys = new Set(second.properties.map(p => p.name?.text));
          rpc ||= ['p_request_id', 'p_action', 'p_expected_round', 'p_expected_points', 'p_expected_revision',
            'p_offer_id', 'p_replace_id'].every(key => keys.has(key));
        }
        if (name === 'changeRequestTeam' && action) {
          if (ts.isStringLiteralLike(action) && action.text === 'cancel') cancel = true;
          if (isVariable(action) && isOfferId(offerId)) {
            checker ??= bindingChecker(tree);
            dispatch ||= hasTeamSelectors(node, action, checker);
          }
        }
        // Metro can reuse one short name for unrelated callbacks. Nested
        // handlers must close over the same declaration in the panel.
        if (ts.isIdentifier(target) && (literal === 'complete' || literal === 'leave')) {
          checker ??= bindingChecker(tree);
          const binding = checker.getSymbolAtLocation(target)?.valueDeclaration;
          if (binding && literal === 'complete' && !second) complete.add(binding);
          if (binding && literal === 'leave' && isVariable(second)) leave.add(binding);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(tree);
  }
  assert.ok(rpc && reads.has('team_revision') && reads.has('selected_helper_count') &&
    cancel && dispatch && [...complete].some(binding => leave.has(binding)),
  'Missing request team support. Keep a client that can complete, cancel and leave teams. See docs/preview-deployment.md.');
}

// A receipt can refer to the parent of the release commit. Inspect its exact
// source, even if the current working tree already has a compatible client.
function checkTeamSource(sha) {
  if (sha !== undefined) assert.match(sha, /^[a-f0-9]{40}$/);
  const files = ['src/lib/requests.ts', 'src/lib/offers.ts', 'src/app/requests/[id].tsx',
    'src/components/RequestOffers.tsx', 'src/components/RequestOfferPanel.tsx'];
  const sources = {};
  for (const file of files) {
    try {
      sources[file] = sha
        ? execFileSync('git', ['cat-file', 'blob', sha + ':' + file], { encoding: 'utf8', stdio: 'pipe' })
        : fs.readFileSync(file, 'utf8');
    } catch (cause) {
      throw new Error('Cannot verify request team support. Missing ' + file + ' in ' + (sha || 'the build source'), { cause });
    }
  }
  checkTeamClient(sources);
}

module.exports = { checkTeamClient, checkTeamSource };
if (require.main === module) {
  const [commit] = process.argv.slice(2);
  checkTeamSource(commit);
  console.log('Verified request team support in ' + (commit || 'the local app source'));
}
