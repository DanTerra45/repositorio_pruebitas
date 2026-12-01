function sumar(a, b) {
  return a + b;
}

export function sumarLista(numeros) {
  return numeros.reduce(sumar, 0);
}

export default sumar;
