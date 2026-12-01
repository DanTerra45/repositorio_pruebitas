import sumar, { sumarLista } from "./sumador.js";

describe("Sumar", () => {
  it("deberia sumar dos numeros", () => {
    expect(sumar(3, 2)).toEqual(5);
  });

  it.each([
    [0, 5, 5],
    [5, 0, 5],
    [0, 0, 0],
    [-3, -2, -5],
    [5, -2, 3],
    [-5, 2, -3],
    [-5, 5, 0],
    [0.5, 0.25, 0.75],
    [Number.MAX_SAFE_INTEGER - 1, 1, Number.MAX_SAFE_INTEGER],
  ])("deberia sumar %s y %s para obtener %s", (a, b, resultado) => {
    expect(sumar(a, b)).toEqual(resultado);
  });

  it.each([
    [0.1, 0.2, 0.3],
    [-0.1, -0.2, -0.3],
    [0.1, -0.2, -0.1],
  ])("deberia sumar los decimales %s y %s", (a, b, resultado) => {
    expect(sumar(a, b)).toBeCloseTo(resultado);
  });
});

describe("Sumar una lista de importes", () => {
  it("deberia devolver cero para una lista vacia", () => {
    expect(sumarLista([])).toEqual(0);
  });

  it("deberia conservar un unico importe", () => {
    expect(sumarLista([7])).toEqual(7);
  });

  it("deberia sumar varios importes", () => {
    expect(sumarLista([10, 20, 5])).toEqual(35);
  });

  it("deberia descontar importes negativos del total", () => {
    expect(sumarLista([20, -5, 2])).toEqual(17);
  });

  it("deberia sumar las devoluciones", () => {
    expect(sumarLista([-3, -2])).toEqual(-5);
  });

  it("deberia anular un importe con su devolucion", () => {
    expect(sumarLista([10, -10])).toEqual(0);
  });

  it("deberia sumar importes decimales", () => {
    expect(sumarLista([0.1, 0.2, 0.3])).toBeCloseTo(0.6);
  });
});
