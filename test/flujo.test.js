// Recorre el flujo completo contra una base simulada: no toca la real
const { test, before, after } = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");

const dia = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Bogota" }).format(new Date(ms));
const HOY = dia(Date.now());
const AYER = dia(Date.now() - 864e5);
const db = {
    usuarios_plastico: [111, 222, 333].map((CEDULA) => ({ CEDULA, NOMBRE: `Persona ${CEDULA}` })),
    ingreso_salida_plastico: [
        { CEDULA: 111, SAP_PDV: 1, ESTADO: "EN PDV", FECHA: `${HOY}T00:00:00`, HORA: "04:01:42 PM", NOMBRE_PDV: "PUNTO 1", CIUDAD_PDV: "CALI", CIUDAD_USUARIO: "BOGOTA", created: "1" },
        { CEDULA: 222, SAP: 1, FECHA_INGRESO: `${AYER}T00:00:00`, created: "1" },
        { CEDULA: 333, SAP: 1, FECHA_INGRESO: HOY, HORA_SALIDA: "17:00:00", created: "1" },
    ],
    pdv_plastico: [{ SAP: 1, PDV: "Punto 1", POBLACION: "Cali", DIRECCION: "Calle 1" }],
    productos_plastico: [
        { SAP_PDV: 1, PRODUCTO: "ZOE BL", MODELO: "ZOE", TALLA: 36 },
        { SAP_PDV: 2, PRODUCTO: "ARES NG", MODELO: "ARES", TALLA: 35 },
        { SAP_PDV: 3, PRODUCTO: "ARES NG", MODELO: "ARES", TALLA: 34 },
        { SAP_PDV: 1, PRODUCTO: "ARES NG", MODELO: "ARES", TALLA: 35 },
    ],
    venta_teorica_plastico: [],
};
let fallo = ""; // "antes": no guarda; "despues": guarda pero responde error
const base = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const tabla = db[url.pathname.slice(1)];
    if (req.headers.authorization !== "Token prueba" || !tabla) { res.statusCode = 401; return res.end("{}"); }
    if (req.method === "GET") {
        return res.end(JSON.stringify({ result: tabla.filter((f) => [...url.searchParams].every(([k, v]) => String(f[k]) === v)) }));
    }
    let cuerpo = "";
    for await (const parte of req) cuerpo += parte;
    if (fallo !== "antes") tabla.push({ _id: `id${tabla.length}`, ...JSON.parse(cuerpo) });
    if (fallo) { res.statusCode = 500; return res.end("{}"); }
    res.end('{"status":"ok","insert_id":"x"}');
});

const PUERTO = 34572;
const ventas = db.venta_teorica_plastico;
let proxy;
const pedir = async (metodo, ruta, body) => {
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api${ruta}`, {
        method: metodo, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
    });
    return { status: r.status, ...(await r.json()) };
};
const vender = (cambios = {}, cedula = 111) => pedir("POST", `/venta/${cedula}`,
    { producto: "ARES NG", talla: 34, cantidad: "2", envio: crypto.randomUUID(), ...cambios });

before(async () => {
    await new Promise((ok) => base.listen(0, "127.0.0.1", ok));
    proxy = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
        env: { ...process.env, PORT: PUERTO, API_TOKEN: "prueba", API_BASE_URL: `http://127.0.0.1:${base.address().port}` },
    });
    await new Promise((ok, mal) => {
        proxy.stdout.once("data", ok);
        proxy.once("exit", () => mal(new Error("El proxy no arrancó")));
    });
});
after(() => { proxy.kill(); base.close(); base.closeAllConnections(); });

test("solo entra quien tiene ingreso hoy y sigue en el punto", async () => {
    assert.equal((await pedir("GET", "/ingreso/abc")).codigo, "CEDULA_INVALIDA");
    assert.equal((await pedir("GET", "/ingreso/999")).codigo, "USUARIO_NO_EXISTE");
    assert.equal((await pedir("GET", "/ingreso/222")).codigo, "SIN_INGRESO");
    assert.equal((await pedir("GET", "/ingreso/333")).codigo, "YA_SALIO");
    assert.equal((await vender({}, 222)).codigo, "SIN_INGRESO");
    assert.equal((await vender({}, 333)).codigo, "YA_SALIO");
    assert.equal(ventas.length, 0);
});

test("entrega los datos del punto y los productos de toda la base", async () => {
    const r = await pedir("GET", "/ingreso/111");
    assert.deepEqual(r.visita, { nombre: "PERSONA 111", cedula: "111", pdv: "PUNTO 1", sap: "1", poblacion: "CALI", direccion: "CALLE 1" });
    assert.deepEqual(r.productos, [
        { producto: "ARES NG", modelo: "ARES", tallas: [34, 35] }, { producto: "ZOE BL", modelo: "ZOE", tallas: [36] },
    ]);
});

test("rechaza cantidades, tallas y productos inválidos", async () => {
    for (const cantidad of ["0", "-1", "1.5", "a", "", null, "1000"]) {
        assert.equal((await vender({ cantidad })).codigo, "CANTIDAD_INVALIDA");
    }
    for (const talla of ["", "abc", "3", "14", "51", "340", "35.5", null]) {
        assert.equal((await vender({ talla })).codigo, "TALLA_INVALIDA");
    }
    assert.equal((await vender({ producto: "OTRO" })).codigo, "PRODUCTO_NO_EXISTE");
    assert.equal((await vender({ envio: "" })).codigo, "DATOS_INVALIDOS");
    assert.equal(ventas.length, 0);
});

test("guarda la venta con la estructura acordada", async () => {
    assert.equal((await vender()).guardado, true);
    const { _id, HORA_REGISTRO, ...venta } = ventas[0];
    assert.match(HORA_REGISTRO, /^\d\d:\d\d:\d\d$/);
    assert.deepEqual(venta, {
        NOMBRE: "PERSONA 111", PDV: "PUNTO 1", CEDULA: 111, SAP: 1, PRODUCTO: "ARES NG", TALLA: 34,
        CANTIDAD_VENDIDA: 2, FECHA_REGISTRO: `${HOY}T00:00:00`, POBLACION: "CALI",
    });
});

test("acepta una talla escrita que no está en la base", async () => {
    ventas.length = 0;
    assert.equal((await vender({ talla: "43" })).guardado, true);
    assert.equal(ventas[0].TALLA, 43);
});

test("doble toque y reintentos no duplican; dos ventas iguales sí cuentan", async () => {
    ventas.length = 0;
    const envio = crypto.randomUUID();
    await Promise.all([vender({ envio }), vender({ envio })]);
    assert.equal(ventas.length, 1);

    for (const caso of ["antes", "despues"]) {
        ventas.length = 0;
        const otro = crypto.randomUUID();
        fallo = caso;
        assert.equal((await vender({ envio: otro })).codigo, "SIN_CONEXION");
        fallo = "";
        assert.equal((await vender({ envio: otro })).guardado, true);
        assert.equal(ventas.length, 1);
    }
    await vender();
    assert.equal(ventas.length, 2);
});
