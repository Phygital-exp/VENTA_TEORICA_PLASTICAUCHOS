const express = require("express");
const cors = require("cors");
const app = express();

// ========== CONFIGURACIÓN (variables de entorno en Railway) ==========
const PORT = process.env.PORT || 3000;
const { API_TOKEN } = process.env;
const API_BASE_URL = (process.env.API_BASE_URL ||
    "https://botai.smartdataautomation.com/api_backend_ai/dinamic-db/report/119").replace(/\/+$/, "");
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "https://phygital-exp.github.io")
    .split(",").map((o) => o.trim().replace(/\/+$/, "")).filter(Boolean);

if (!API_TOKEN) {
    console.error("❌ Falta la variable de entorno API_TOKEN");
    process.exit(1);
}

const COLECCIONES = {
    ingresos: "ingreso_salida_plastico",
    pdvs: "pdv_plastico",
    usuarios: "usuarios_plastico",
    productos: "productos_plastico",
    ventas: "venta_teorica_plastico",
};

const ESTADOS_EN_PUNTO = ["EN PDV", "EN PUNTO"]; // el bot guarda "EN PDV"
const ZONA_HORARIA = "America/Bogota";
const CANTIDAD_MAXIMA = 999;
const TALLA_MINIMA = 15;
const TALLA_MAXIMA = 50;
const CACHE_PRODUCTOS_MS = 10 * 60 * 1000;
const CACHE_ENVIOS_MS = 60 * 60 * 1000;
const CACHE_VISITA_MS = 30 * 1000; // corto: al marcar salida se debe bloquear pronto
const TIEMPO_MAXIMO_MS = 30 * 1000;

app.use(cors({ origin: ALLOWED_ORIGINS }));
app.use(express.json({ limit: "20kb" }));

// ========== UTILIDADES ==========
class ErrorApi extends Error {
    constructor(status, codigo, mensaje, extra = {}) {
        super(mensaje);
        Object.assign(this, { status, codigo, extra });
    }
}

const manejar = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const texto = (valor) => String(valor ?? "").trim().replace(/\s+/g, " ");
const mayusculas = (valor) => texto(valor).toUpperCase();
const mismo = (a, b) => texto(a) !== "" && texto(a) === texto(b);
// Conserva como número lo que es número, igual que en las demás tablas
const numeroOTexto = (valor) => (/^[1-9]\d{0,14}$/.test(texto(valor)) ? Number(valor) : mayusculas(valor));

const diaBogota = (fecha) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONA_HORARIA }).format(fecha);
const hoy = () => diaBogota(new Date());
const horaActual = () => new Intl.DateTimeFormat("en-GB", {
    timeZone: ZONA_HORARIA, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
}).format(new Date());

// Acepta "2026-12-29", "2026-12-29T00:00:00" y "29/12/2026"
function diaDe(valor) {
    const t = texto(valor);
    const latino = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
    if (latino) return `${latino[3]}-${latino[2].padStart(2, "0")}-${latino[1].padStart(2, "0")}`;
    return t.slice(0, 10);
}

function primero(fila, campos) {
    for (const campo of campos) if (texto(fila?.[campo]) !== "") return fila[campo];
    return null;
}

// Evita que un doble toque registre dos veces la misma venta
const colas = new Map();
function enOrden(clave, fn) {
    const actual = (colas.get(clave) || Promise.resolve()).then(fn);
    const cola = actual.catch(() => {});
    colas.set(clave, cola);
    cola.then(() => { if (colas.get(clave) === cola) colas.delete(clave); });
    return actual;
}

// ========== BASE DE DATOS (dinamic-db) ==========
async function llamar(coleccion, { filtros, documento } = {}) {
    const query = filtros ? `?${new URLSearchParams(filtros)}` : "";
    let response;
    try {
        response = await fetch(`${API_BASE_URL}/${coleccion}${query}`, {
            method: documento ? "POST" : "GET",
            headers: { Authorization: `Token ${API_TOKEN}`, "Content-Type": "application/json" },
            body: documento ? JSON.stringify(documento) : undefined,
            signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS),
        });
        if (response.ok) return await response.json();
        console.error(`❌ ${coleccion} respondió ${response.status}: ${(await response.text()).slice(0, 200)}`);
    } catch (err) {
        console.error(`❌ ${coleccion}:`, err.message);
    }
    throw new ErrorApi(502, "SIN_CONEXION", documento
        ? "No pudimos guardar. Revisa tu conexión e intenta de nuevo."
        : "No pudimos consultar la información. Intenta de nuevo.");
}

async function consultar(coleccion, filtros) {
    const datos = await llamar(coleccion, { filtros });
    if (!Array.isArray(datos?.result)) {
        console.error(`❌ ${coleccion}: respuesta sin "result"`);
        throw new ErrorApi(502, "SIN_CONEXION", "No pudimos consultar la información. Intenta de nuevo.");
    }
    return datos.result;
}

// ========== PERSONA E INGRESO ==========
function validarCedula(valor) {
    const cedula = texto(valor);
    if (!/^\d{3,15}$/.test(cedula)) {
        throw new ErrorApi(400, "CEDULA_INVALIDA", "Escribe tu cédula solo con números, sin puntos ni espacios.");
    }
    return cedula;
}

// "created" lo pone la base en UTC; las demás fechas ya vienen en hora de Colombia
function diaIngreso(ingreso) {
    const fecha = primero(ingreso, ["FECHA_INGRESO", "FECHA_REGISTRO", "FECHA"]);
    if (fecha) return diaDe(fecha);
    const creado = new Date(`${texto(ingreso.created).slice(0, 19)}Z`);
    return Number.isNaN(creado.getTime()) ? "" : diaBogota(creado);
}

// El bot deja ESTADO "EN PDV" mientras la persona está en el punto. La salida puede venir como otro ESTADO, como fecha u hora de salida, o como registro aparte
function yaSalio(ingreso) {
    const estado = mayusculas(ingreso.ESTADO);
    return (estado !== "" && !ESTADOS_EN_PUNTO.includes(estado))
        || primero(ingreso, ["FECHA_SALIDA", "HORA_SALIDA"]) !== null
        || ["TIPO", "REGISTRO", "ACCION"].some((campo) => mayusculas(ingreso[campo]) === "SALIDA");
}

// Al registrar ventas se reutiliza la visita unos segundos; en lo demás siempre se consulta de nuevo
const cacheVisitas = new Map();

async function obtenerVisita(valorCedula) {
    const cedula = validarCedula(valorCedula);
    const guardada = cacheVisitas.get(cedula);
    if (guardada && Date.now() < guardada.expira && guardada.dia === hoy()) return guardada.visita;
    return consultarVisita(cedula);
}

// Toma el ingreso más reciente de hoy y completa los datos con usuarios y puntos de venta
async function consultarVisita(cedula) {
    const [ingresos, usuarios] = await Promise.all([
        consultar(COLECCIONES.ingresos, { CEDULA: cedula }),
        consultar(COLECCIONES.usuarios, { CEDULA: cedula }),
    ]);
    const usuario = usuarios.find((u) => mismo(u.CEDULA, cedula));
    const ingreso = ingresos
        .filter((i) => mismo(i.CEDULA, cedula) && diaIngreso(i) === hoy())
        .sort((a, b) => texto(b.created).localeCompare(texto(a.created)))[0];

    if (!ingreso) {
        if (!usuario) {
            throw new ErrorApi(404, "USUARIO_NO_EXISTE", "No encontramos esa cédula. Revísala e intenta de nuevo.");
        }
        throw new ErrorApi(409, "SIN_INGRESO",
            "Hoy no has registrado tu ingreso. Vuelve al bot, realiza el ingreso del día de hoy y regresa aquí.",
            { nombre: mayusculas(usuario.NOMBRE) });
    }

    if (yaSalio(ingreso)) {
        throw new ErrorApi(409, "YA_SALIO",
            "Ya registraste tu salida del punto de venta, por eso no puedes registrar ventas. Si sigues en el punto, vuelve al bot y registra tu ingreso.",
            { nombre: mayusculas(primero(ingreso, ["USUARIO", "NOMBRE", "NOMBRE_USUARIO"]) ?? usuario?.NOMBRE) });
    }

    const sap = texto(primero(ingreso, ["SAP_PDV", "SAP"]));
    if (!sap) {
        throw new ErrorApi(409, "INGRESO_SIN_PDV",
            "Tu ingreso de hoy no tiene punto de venta. Vuelve al bot y regístralo de nuevo.");
    }
    const pdv = (await consultar(COLECCIONES.pdvs, { SAP: sap })).find((p) => mismo(p.SAP, sap));
    const visita = {
        cedula,
        sap,
        nombre: mayusculas(primero(ingreso, ["USUARIO", "NOMBRE", "NOMBRE_USUARIO"]) ?? usuario?.NOMBRE),
        direccion: mayusculas(pdv?.DIRECCION),
        pdv: mayusculas(pdv?.PDV ?? primero(ingreso, ["NOMBRE_PDV", "PDV"])),
        poblacion: mayusculas(pdv?.POBLACION ?? primero(ingreso, ["CIUDAD_PDV", "POBLACION", "CIUDAD"])),
    };
    for (const [k, v] of cacheVisitas) if (Date.now() >= v.expira) cacheVisitas.delete(k);
    cacheVisitas.set(cedula, { visita, dia: hoy(), expira: Date.now() + CACHE_VISITA_MS });
    return visita;
}

// ========== PRODUCTOS ==========
// Todos los productos de la base, sin importar el punto: [{ producto, modelo, tallas }]
let cacheProductos = { productos: null, expira: 0 };
let cargaProductos = null;

async function cargarProductos() {
    const unicos = new Map();
    for (const p of await consultar(COLECCIONES.productos)) {
        const producto = mayusculas(p.PRODUCTO);
        if (!producto || !texto(p.TALLA)) continue;
        const actual = unicos.get(producto) || { producto, modelo: mayusculas(p.MODELO), tallas: new Set() };
        actual.tallas.add(numeroOTexto(p.TALLA));
        unicos.set(producto, actual);
    }
    if (!unicos.size) throw new ErrorApi(502, "SIN_PRODUCTOS", "No encontramos productos. Intenta de nuevo más tarde.");
    const productos = [...unicos.values()]
        .map((p) => ({ ...p, tallas: [...p.tallas].sort((a, b) => Number(a) - Number(b)) }))
        .sort((a, b) => a.producto.localeCompare(b.producto));
    cacheProductos = { productos, expira: Date.now() + CACHE_PRODUCTOS_MS };
    return productos;
}

// La tabla es grande: si ya hay una lista se responde con ella y se renueva por detrás
async function obtenerProductos() {
    if (Date.now() < cacheProductos.expira) return cacheProductos.productos;
    cargaProductos ??= cargarProductos().finally(() => { cargaProductos = null; });
    if (!cacheProductos.productos) return cargaProductos;
    cargaProductos.catch((err) => console.error("❌ No se renovaron los productos:", err.message));
    return cacheProductos.productos;
}

// ========== VENTAS ==========
// envio -> { documento, guardado }: permite reintentar el mismo envío sin duplicar la venta
const envios = new Map();

async function yaQuedoGuardada(documento) {
    const filas = await consultar(COLECCIONES.ventas, { CEDULA: documento.CEDULA });
    return filas.some((f) => Object.entries(documento).every(([campo, valor]) => campo === "FECHA_REGISTRO"
        ? diaDe(f[campo]) === diaDe(valor) : texto(f[campo]) === texto(valor)));
}

async function registrarVenta(envio, crearDocumento) {
    const previo = envios.get(envio);
    if (previo?.guardado) return previo.documento;
    if (previo && await yaQuedoGuardada(previo.documento)) {
        previo.guardado = true;
        return previo.documento;
    }
    for (const [k, v] of envios) if (Date.now() >= v.expira) envios.delete(k);
    const actual = { documento: previo?.documento ?? crearDocumento(), guardado: false, expira: Date.now() + CACHE_ENVIOS_MS };
    envios.set(envio, actual);
    await llamar(COLECCIONES.ventas, { documento: actual.documento });
    actual.guardado = true;
    return actual.documento;
}

// ========== RUTAS ==========
app.get("/", (req, res) => res.json({ status: "ok", service: "proxy-venta-teorica-plasticauchos" }));

// 1. Cédula: valida el ingreso de hoy y entrega los datos del punto y los productos
app.get("/api/ingreso/:cedula", manejar(async (req, res) => {
    const { cedula, nombre, pdv, sap, poblacion, direccion } = await consultarVisita(validarCedula(req.params.cedula));
    res.json({ visita: { nombre, cedula, pdv, sap, poblacion, direccion }, productos: await obtenerProductos() });
}));

// 2. Registra una venta: { producto, talla, cantidad, envio }
app.post("/api/venta/:cedula", manejar(async (req, res) => {
    const { body = {} } = req;
    const cantidad = texto(body.cantidad);
    if (!/^\d+$/.test(cantidad) || Number(cantidad) < 1 || Number(cantidad) > CANTIDAD_MAXIMA) {
        throw new ErrorApi(400, "CANTIDAD_INVALIDA", `Escribe cuántos pares vendiste, de 1 a ${CANTIDAD_MAXIMA}.`);
    }
    const envio = texto(body.envio);
    if (!/^[\w-]{8,64}$/.test(envio)) throw new ErrorApi(400, "DATOS_INVALIDOS", "Los datos enviados no son válidos.");

    const [visita, productos] = await Promise.all([obtenerVisita(req.params.cedula), obtenerProductos()]);
    const producto = productos.find((p) => p.producto === mayusculas(body.producto));
    if (!producto) throw new ErrorApi(404, "PRODUCTO_NO_EXISTE", "Ese producto no existe. Búscalo de nuevo.");
    // La talla la escribe la persona: puede ser una que no esté en la base
    const talla = /^\d{2}$/.test(texto(body.talla)) ? Number(body.talla) : 0;
    if (talla < TALLA_MINIMA || talla > TALLA_MAXIMA) {
        throw new ErrorApi(400, "TALLA_INVALIDA", `Escribe una talla de ${TALLA_MINIMA} a ${TALLA_MAXIMA}.`);
    }

    const id = `${visita.cedula}|${envio}`;
    const venta = await enOrden(id, () => registrarVenta(id, () => ({
        NOMBRE: visita.nombre,
        PDV: visita.pdv,
        CEDULA: numeroOTexto(visita.cedula),
        SAP: numeroOTexto(visita.sap),
        PRODUCTO: producto.producto,
        TALLA: talla,
        CANTIDAD_VENDIDA: Number(cantidad),
        FECHA_REGISTRO: `${hoy()}T00:00:00`,
        HORA_REGISTRO: horaActual(),
        POBLACION: visita.poblacion,
    })));
    res.json({ guardado: true, producto: venta.PRODUCTO, talla: venta.TALLA, cantidad: venta.CANTIDAD_VENDIDA });
}));

// ========== ERRORES ==========
app.use((req, res) => res.status(404).json({ codigo: "RUTA_NO_EXISTE", error: "Ruta no encontrada" }));

app.use((err, req, res, next) => {
    if (err instanceof ErrorApi) {
        return res.status(err.status).json({ codigo: err.codigo, error: err.message, ...err.extra });
    }
    if (err.type === "entity.parse.failed" || err.type === "entity.too.large") {
        return res.status(400).json({ codigo: "DATOS_INVALIDOS", error: "Los datos enviados no son válidos." });
    }
    console.error("❌ Error inesperado:", err);
    res.status(500).json({ codigo: "ERROR", error: "Ocurrió un error inesperado. Intenta de nuevo." });
});

app.listen(PORT, () => {
    console.log(`Proxy de venta teórica escuchando en el puerto ${PORT}`);
    console.log(`Orígenes permitidos: ${ALLOWED_ORIGINS.join(", ")}`);
    obtenerProductos().catch((err) => console.error("❌ Carga inicial de productos:", err.message));
});
