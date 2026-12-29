import { isBuiltin } from 'node:module';
import { relative, posix } from 'node:path';

const contracts = ['@salon/contracts', '@salon/contracts/voucher', '@salon/contracts/mixed-voucher'];
const allowed = {
  'apps/api': [...contracts, '@salon/db', '@salon/business'],
  'packages/business': [...contracts, '@salon/db'],
  'packages/db': [],
  'packages/contracts': [],
};

function startsTransaction(node) {
  if (node.type !== 'CallExpression') return false;
  const fn = node.callee;
  if (fn.type === 'Identifier') return fn.name === 'withPrincipal';
  if (fn.type !== 'MemberExpression' || fn.property.name !== 'transaction') return false;
  const owner = fn.object;
  return owner.name === 'db' || (owner.type === 'MemberExpression' && owner.property.name === 'db');
}

export default {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const file = relative(context.cwd, context.filename).replaceAll('\\', '/');
    const root = file.split('/').slice(0, 2).join('/');
    const client = root.startsWith('apps/') && root !== 'apps/api';
    const portable = client || root === 'packages/contracts';
    const allowedRoots = [root];
    if (['apps/admin-web', 'apps/owner-web'].includes(root)) allowedRoots.push('apps/shared-web');

    function check(node) {
      if (!node) return;
      const name = node.value ?? (node.type === 'TemplateLiteral' && !node.expressions.length
        ? node.quasis[0].value.cooked : null);
      if (typeof name !== 'string') {
        context.report({ node, message: '模块路径必须是可静态检查的字符串。' });
        return;
      }
      const spec = name.replaceAll('\\', '/').split(/[?#]/)[0];
      const local = spec.startsWith('.') || posix.isAbsolute(spec);
      const target = posix.join(posix.dirname(file), spec);
      // Existing web workbenches share these owner components.
      const webComponent = root === 'apps/shared-web' && (
        ['apps/owner-web/src/ui', 'apps/owner-web/src/format'].includes(target) ||
        (file === 'apps/shared-web/payment-workbench.tsx' &&
          ['apps/owner-web/src/channel-refunds', 'apps/owner-web/src/payment-resolutions'].includes(target)));
      const forbidden = local
        ? posix.isAbsolute(spec) || (!webComponent && !allowedRoots.some(prefix => target.startsWith(prefix + '/')))
        : spec.startsWith('@salon/')
          ? !(allowed[root] ?? contracts).includes(spec)
          : (portable && (isBuiltin(spec) || /^(node:|pg(?:\/|$)|drizzle-orm(?:\/|$)|@nestjs\/|dotenv(?:\/|$))/.test(spec)))
            || (root === 'packages/business' && /^@nestjs\//.test(spec))
            || (root === 'apps/api' && /^(pg|drizzle-orm)(\/|$)/.test(spec) && file !== 'apps/api/src/recovery-gate.ts');
      if (forbidden) context.report({ node, message: root + ' 不允许依赖 ' + name });
    }

    return {
      TSPropertySignature(node) {
        if (root !== 'packages/contracts' || !/Fen$/.test(node.key.name ?? node.key.value)) return;
        const type = node.typeAnnotation?.typeAnnotation;
        const members = type?.type === 'TSUnionType' ? type.types : [type];
        if (members.some(t => !['TSNullKeyword', 'TSUndefinedKeyword', 'TSStringKeyword'].includes(t?.type)
          && !(t?.type === 'TSLiteralType' && typeof t.literal.value === 'string' && /^-?\d+$/.test(t.literal.value)))) {
          context.report({ node, message: '金额契约须用整数字符串表示分。' });
        }
      },
      ImportDeclaration: node => check(node.source),
      ExportNamedDeclaration: node => check(node.source),
      ExportAllDeclaration: node => check(node.source),
      ImportExpression: node => check(node.source),
      TSImportType: node => check(node.source ?? node.argument?.literal ?? node.parameter),
      TSExternalModuleReference: node => check(node.expression),
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') check(node.arguments[0]);
        if (root === 'packages/business' && startsTransaction(node)
          && context.sourceCode.getAncestors(node).some(startsTransaction)) {
          context.report({ node, message: '业务事务内请传递当前 tx，避免通过独立连接再次提交。' });
        }
      },
      MemberExpression(node) {
        if (portable && node.object.type === 'Identifier' && node.object.name === 'process'
          && (node.property.name === 'env' || node.property.value === 'env')) {
          context.report({ node, message: '共享契约和客户端源码不能读取服务端环境。' });
        }
      },
    };
  },
};
