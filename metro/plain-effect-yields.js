const path = require("node:path");

const APP_SOURCE = path.join(__dirname, "..", "src") + path.sep;
const EFFECT_BODY = /^Effect\.(?:gen|fn|fnUntraced)$/;

const writtenDelegations = {
  YieldExpression(yielded) {
    const call = yielded.getFunctionParent()?.parentPath;
    if (yielded.node.delegate && call?.isCallExpression() && EFFECT_BODY.test(call.get("callee").toString())) {
      yielded.node.delegate = false;
    }
  },
};

module.exports = function plainEffectYields() {
  return {
    name: "plain-effect-yields",
    visitor: {
      Program(program, { filename }) {
        if (filename?.startsWith(APP_SOURCE)) program.traverse(writtenDelegations);
      },
    },
  };
};
