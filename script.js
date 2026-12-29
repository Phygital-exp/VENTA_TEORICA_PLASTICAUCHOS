// ------------------------------------
// CONFIGURACIÓN
// ------------------------------------
// URL pública del proxy en Railway (rama Proxy)
const EN_LOCAL = ["localhost", "127.0.0.1"].includes(location.hostname);
const PROXY_URL = EN_LOCAL ? "http://localhost:3000" : "https://ventateoricaplasticauchos-production.up.railway.app";
const TIEMPO_MAXIMO_MS = 60000;
const CANTIDAD_MAXIMA = 999;
const TALLA_MINIMA = 15;
const TALLA_MAXIMA = 50;

// Errores que no dejan registrar ventas y qué se le muestra a la persona
const BLOQUEOS = {
    SIN_INGRESO: { icono: "📍", titulo: "Te falta el ingreso de hoy" },
    YA_SALIO: { icono: "🚪", titulo: "Ya marcaste salida" },
    INGRESO_SIN_PDV: { icono: "📍", titulo: "Tu ingreso no tiene punto de venta" },
};

// ------------------------------------
// ESTADO
// ------------------------------------
let cedula = "";
let visita = null;
let productos = [];
let volver = null; // qué hace el botón Volver en la pantalla actual

const $ = (id) => document.getElementById(id);
const pantalla = $("pantalla");

// ------------------------------------
// UTILIDADES
// ------------------------------------
function esc(valor) {
    return String(valor ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

const normalizar = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();

function mostrar(html, { atras = null } = {}) {
    pantalla.innerHTML = html;
    $("aviso").hidden = true;
    volver = atras;
    $("btnVolver").hidden = !atras;
    $("btnSalir").hidden = !cedula;
    window.scrollTo(0, 0);
}

let temporizadorAviso;
function avisar(mensaje, tipo = "error") {
    const aviso = $("aviso");
    aviso.textContent = mensaje;
    aviso.className = `aviso ${tipo}`;
    aviso.hidden = false;
    clearTimeout(temporizadorAviso);
    temporizadorAviso = setTimeout(() => { aviso.hidden = true; }, tipo === "ok" ? 2000 : 6000);
}

// Muestra una ventana y devuelve el valor del botón tocado ("" si se cierra)
function preguntar(html, botones) {
    const dialogo = $("dialogo");
    dialogo.innerHTML = `<form method="dialog">${html}<div class="dialogo-botones">${botones.map((b) =>
        `<button class="btn ${b.clase || ""}" value="${esc(b.valor)}">${esc(b.texto)}</button>`).join("")}</div></form>`;
    dialogo.returnValue = "";
    dialogo.showModal();
    return new Promise((ok) => dialogo.addEventListener("close", () => ok(dialogo.returnValue), { once: true }));
}

async function conCarga(texto, fn) {
    $("cargandoTexto").textContent = texto;
    $("cargando").hidden = false;
    try { return await fn(); } finally { $("cargando").hidden = true; }
}

async function api(metodo, ruta, body) {
    let respuesta;
    let datos;
    try {
        respuesta = await fetch(`${PROXY_URL}/api${ruta}`, {
            method: metodo,
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout ? AbortSignal.timeout(TIEMPO_MAXIMO_MS) : undefined,
        });
        datos = await respuesta.json();
    } catch {
        throw Object.assign(new Error("No hay conexión. Revisa tu internet e intenta de nuevo."), { codigo: "SIN_CONEXION" });
    }
    if (!respuesta.ok) throw Object.assign(new Error(datos.error || "Ocurrió un error. Intenta de nuevo."), datos);
    return datos;
}

const pares = (n) => `${n} ${Number(n) === 1 ? "par" : "pares"}`;
const codigoEnvio = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

// ------------------------------------
// 1. CÉDULA
// ------------------------------------
function pantallaCedula(valor = "") {
    cedula = "";
    visita = null;
    try { sessionStorage.removeItem("cedula"); } catch { /* sin almacenamiento */ }
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">👋</div>
            <h1>¡Hola!</h1>
            <p>Escribe tu cédula para registrar tus ventas</p>
            <form id="formCedula" novalidate>
                <input id="cedula" class="campo-grande" type="text" inputmode="numeric" autocomplete="off" maxlength="15"
                    placeholder="Número de cédula" aria-label="Número de cédula" value="${esc(valor)}">
                <button class="btn">Ingresar</button>
            </form>
        </section>`);
    $("cedula").addEventListener("input", (e) => { e.target.value = e.target.value.replace(/\D/g, ""); });
    $("formCedula").addEventListener("submit", (e) => {
        e.preventDefault();
        const numero = $("cedula").value;
        if (numero.length < 3) return avisar("Escribe tu número de cédula.");
        document.activeElement.blur();
        ingresar(numero);
    });
}

async function ingresar(numero) {
    try {
        const datos = await conCarga("Revisando tu ingreso de hoy…", () => api("GET", `/ingreso/${numero}`));
        cedula = numero;
        visita = datos.visita;
        productos = datos.productos;
        try { sessionStorage.setItem("cedula", numero); } catch { /* sin almacenamiento */ }
        pantallaProductos();
    } catch (err) {
        if (BLOQUEOS[err.codigo]) return pantallaBloqueo(err, numero);
        if (!cedula) pantallaCedula(numero);
        avisar(err.message);
    }
}

function pantallaBloqueo(err, numero = cedula) {
    const { icono, titulo } = BLOQUEOS[err.codigo];
    const nombre = err.nombre || visita?.nombre;
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">${icono}</div>
            <h1>${titulo}</h1>
            ${nombre ? `<p class="fuerte">${esc(nombre)}</p>` : ""}
            <p>${esc(err.message)}</p>
            <button class="btn" id="reintentar" type="button">Ya lo hice, revisar de nuevo</button>
            <button class="btn claro" id="otra" type="button">Usar otra cédula</button>
        </section>`);
    $("reintentar").onclick = () => ingresar(numero);
    $("otra").onclick = () => pantallaCedula();
}

// ------------------------------------
// 2. ELEGIR PRODUCTO
// ------------------------------------
function pantallaProductos() {
    mostrar(`
        <div class="buscador">
            <input id="buscar" type="search" autocomplete="off" placeholder="🔍 Buscar producto" aria-label="Buscar producto">
        </div>
        <div id="bienvenida">
            <h1>Bienvenido(a), ${esc(visita.nombre)}</h1>
            <p class="punto">📍 <strong>${esc(visita.pdv)}</strong><br>${esc(visita.poblacion)} · SAP ${esc(visita.sap)}</p>
            <h2>¿Qué producto vendiste?</h2>
        </div>
        <div id="lista"></div>`);
    const lista = $("lista");
    // Cada palabra debe estar en el nombre o el modelo
    const pintar = (consulta) => {
        const palabras = normalizar(consulta).split(/\s+/).filter(Boolean);
        const hallados = productos.filter((p) => palabras.every((x) => normalizar(`${p.producto} ${p.modelo}`).includes(x)));
        $("bienvenida").hidden = palabras.length > 0;
        lista.innerHTML = hallados.length
            ? hallados.map((p) => `
                <button class="hallado" data-producto="${esc(p.producto)}" type="button">
                    <span><strong>${esc(p.producto)}</strong><small>Modelo ${esc(p.modelo)}</small></span><em>›</em>
                </button>`).join("")
            : `<p class="centro">No encontramos “${esc(consulta)}”. Prueba con menos palabras.</p>`;
    };
    pintar("");
    $("buscar").oninput = (e) => pintar(e.target.value.trim());
    lista.onclick = (e) => {
        const boton = e.target.closest("[data-producto]");
        if (boton) pantallaVenta(productos.find((p) => p.producto === boton.dataset.producto));
    };
}

// ------------------------------------
// 3. TALLA Y CANTIDAD
// ------------------------------------
function pantallaVenta(producto) {
    let envio = codigoEnvio(); // se conserva al reintentar, para no duplicar la venta
    mostrar(`
        <h1>${esc(producto.producto)}</h1>
        <form id="formVenta" novalidate>
            <h2>1. Escribe la talla que vendiste</h2>
            <input id="talla" class="campo-talla" type="text" inputmode="numeric" autocomplete="off" maxlength="2" placeholder="Ej: 36" aria-label="Talla">
            <h2>2. ¿Cuántos pares vendiste?</h2>
            <div class="cantidad">
                <button type="button" id="menos" aria-label="Quitar uno">−</button>
                <input id="cantidad" type="text" inputmode="numeric" autocomplete="off" maxlength="3" placeholder="0" aria-label="Cantidad de pares">
                <button type="button" id="mas" aria-label="Agregar uno">+</button>
            </div>
            <button class="btn verde">Registrar venta</button>
        </form>`, { atras: pantallaProductos });

    const campo = $("cantidad");
    const campoTalla = $("talla");
    const cambiar = (n) => { campo.value = Math.min(CANTIDAD_MAXIMA, Math.max(1, Number(campo.value) + n)); envio = codigoEnvio(); };
    $("menos").onclick = () => cambiar(-1);
    $("mas").onclick = () => cambiar(1);
    $("formVenta").oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, ""); envio = codigoEnvio(); };
    $("formVenta").onsubmit = async (e) => {
        e.preventDefault();
        const talla = Number(campoTalla.value);
        const cantidad = Number(campo.value);
        if (!talla) { campoTalla.focus(); return avisar("Escribe la talla que vendiste."); }
        if (talla < TALLA_MINIMA || talla > TALLA_MAXIMA) {
            campoTalla.focus();
            return avisar(`Revisa la talla: debe ser de ${TALLA_MINIMA} a ${TALLA_MAXIMA}.`);
        }
        if (!cantidad) { campo.focus(); return avisar("Escribe cuántos pares vendiste."); }
        document.activeElement.blur();
        const r = await preguntar(`<h2>¿Está bien esta venta?</h2>
            <p class="resumen"><strong>${esc(producto.producto)}</strong><br>Talla <strong>${esc(talla)}</strong><br>Vendiste <strong>${pares(cantidad)}</strong></p>
            ${producto.tallas.some((t) => Number(t) === talla) ? "" : `<p class="ojo">⚠️ La talla ${talla} no aparece en la lista de este producto. Revisa que esté bien escrita.</p>`}
            <p>Después de registrarla no se puede cambiar.</p>`,
        [{ texto: "Sí, registrar", valor: "si", clase: "verde" }, { texto: "No, corregir", valor: "", clase: "claro" }]);
        if (r !== "si") return;
        try {
            const venta = await conCarga("Guardando tu venta…", () => api("POST", `/venta/${cedula}`,
                { producto: producto.producto, talla, cantidad, envio }));
            pantallaGuardada(producto, venta);
        } catch (err) {
            if (BLOQUEOS[err.codigo]) return pantallaBloqueo(err);
            avisar(err.codigo === "SIN_CONEXION"
                ? "No pudimos confirmar tu venta. Toca “Registrar venta” otra vez sin cambiar nada: no se va a duplicar."
                : err.message);
        }
    };
}

// ------------------------------------
// 4. VENTA GUARDADA
// ------------------------------------
function pantallaGuardada(producto, venta) {
    mostrar(`
        <section class="tarjeta centro">
            <div class="icono">✅</div>
            <h1>¡Venta registrada!</h1>
            <p class="resumen"><strong>${esc(venta.producto)}</strong><br>Talla <strong>${esc(venta.talla)}</strong> · <strong>${pares(venta.cantidad)}</strong></p>
            <button class="btn" id="otroProducto" type="button">Registrar otro producto</button>
            <button class="btn claro" id="otraTalla" type="button">Otra talla de este mismo</button>
            <p>Si ya terminaste, puedes volver al bot.</p>
        </section>`, { atras: pantallaProductos });
    $("otroProducto").onclick = pantallaProductos;
    $("otraTalla").onclick = () => pantallaVenta(producto);
}

// ------------------------------------
// NAVEGACIÓN
// ------------------------------------
$("btnVolver").onclick = () => volver?.();
$("btnSalir").onclick = async () => {
    const r = await preguntar("<h2>¿Quieres salir?</h2><p>Las ventas que ya registraste quedan guardadas.</p>",
        [{ texto: "Sí, salir", valor: "si" }, { texto: "No", valor: "", clase: "claro" }]);
    if (r === "si") pantallaCedula();
};

// El botón "atrás" del celular hace lo mismo que Volver, en vez de cerrar la página
history.pushState(null, "");
window.addEventListener("popstate", () => {
    if (!cedula) return history.back();
    history.pushState(null, "");
    if ($("dialogo").open) return $("dialogo").close("");
    if ($("cargando").hidden) volver?.();
});
let guardada = "";
try { guardada = sessionStorage.getItem("cedula") || ""; } catch { /* sin almacenamiento */ }
pantallaCedula(guardada);
if (guardada) ingresar(guardada);
