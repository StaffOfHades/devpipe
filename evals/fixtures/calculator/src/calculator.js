export function add(leftOperand, rightOperand) {
  return leftOperand + rightOperand;
}

export function subtract(leftOperand, rightOperand) {
  return leftOperand - rightOperand;
}

export function multiply(leftOperand, rightOperand) {
  return leftOperand * rightOperand;
}

export function divide(leftOperand, rightOperand) {
  if (rightOperand === 0) {
    throw new Error(`Cannot divide ${leftOperand} by zero`);
  }
  return leftOperand / rightOperand;
}

export function power(base, exponent) {
  if (!Number.isInteger(exponent)) {
    throw new Error(`Exponent must be an integer; got ${exponent}`);
  }
  return base ** exponent;
}
