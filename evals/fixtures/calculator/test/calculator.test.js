import { test } from "node:test";
import assert from "node:assert/strict";
import { add, subtract, multiply, divide, power } from "../src/calculator.js";

test("add sums two numbers", () => {
  assert.equal(add(2, 3), 5);
});

test("subtract returns the difference", () => {
  assert.equal(subtract(5, 3), 2);
});

test("subtract is not commutative — operand order matters", () => {
  assert.equal(subtract(3, 5), -2);
});

test("subtract of zero minus zero returns zero", () => {
  assert.equal(subtract(0, 0), 0);
});

test("multiply returns the product", () => {
  assert.equal(multiply(4, 3), 12);
});

test("divide returns the quotient", () => {
  assert.equal(divide(12, 3), 4);
});

test("divide by zero throws an error identifying the dividend", () => {
  assert.throws(
    () => divide(7, 0),
    (err) => err instanceof Error && /zero/i.test(err.message) && err.message.includes("7")
  );
});

test("power raises a base to a positive integer exponent", () => {
  assert.equal(power(2, 10), 1024);
});

test("power with a zero exponent returns 1", () => {
  assert.equal(power(5, 0), 1);
});

test("power with a negative integer exponent returns the reciprocal", () => {
  assert.equal(power(2, -2), 0.25);
});

test("power with a non-integer exponent throws an error identifying the exponent", () => {
  assert.throws(
    () => power(2, 0.5),
    (err) => err instanceof Error && /integer/i.test(err.message) && err.message.includes("0.5")
  );
});
