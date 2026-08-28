const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const express = require('express');
const fs = require('fs');
const pino = require('pino');
const qrcode = require('qrcode'); // 👈 NUEVO: Importado para generar la imagen del QR

// --- VARIABLES GLOBALES PARA LA WEB ---
let qrCodeDataURL = ''; 
let botConnected = false;

// --- SERVIDOR EXPRESS ---
const app = express();
const PORT = process.env.PORT || 3000;

app.get('/', (req, res) => {
    if (botConnected) {
        res.send(`
            <div style="text-align:center; font-family:sans-serif; margin-top:50px;">
                <h1 style="color: green;">✅ ¡Bot Tienda Samantha Online 24/7 🚀!</h1>
                <p>El bot ya se encuentra conectado y funcionando correctamente con WhatsApp.</p>
            </div>
        `);
    } else if (qrCodeDataURL) {
        res.send(`
            <div style="text-align:center; font-family:sans-serif; margin-top:50px;">
                <h2>📱 Escanea el código QR con tu WhatsApp:</h2>
                <img src="${qrCodeDataURL}" alt="Código QR de WhatsApp" style="width:300px; height:300px; border: 2px solid #ccc; border-radius: 10px; padding: 10px;" />
                <p><em>Esta página se recargará automáticamente cada 5 segundos...</em></p>
                <script>
                    setTimeout(() => { location.reload(); }, 5000);
                </script>
            </div>
        `);
    } else {
        res.send(`
            <div style="text-align:center; font-family:sans-serif; margin-top:50px;">
                <h1>⏳ Generando código QR, por favor espera...</h1>
                <p>Recarga la página en unos segundos.</p>
                <script>setTimeout(() => { location.reload(); }, 3000);</script>
            </div>
        `);
    }
});

app.listen(PORT, () => console.log(`Servidor activo en puerto ${PORT}`));

// --- BASE DE DATOS LOCAL ---
const DB_FILE = './db.json';

function loadDB() {
    if (!fs.existsSync(DB_FILE)) {
        const initialData = { saldos: {}, stock: {}, precios: {}, historial_ventas: [] };
        fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
        return initialData;
    }
    try {
        const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
        if (!data.historial_ventas) data.historial_ventas = [];
        return data;
    } catch (e) {
        return { saldos: {}, stock: {}, precios: {}, historial_ventas: [] };
    }
}

function saveDB(data) { 
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2)); 
}

function obtenerFecha() { 
    return new Date().toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric' }); 
}

// --- LÓGICA PRINCIPAL DEL BOT ---
async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();
    
    // Cambiamos printQRInTerminal a false porque ahora lo mandamos a la web
    const sock = makeWASocket({ version, logger: pino({ level: 'silent' }), printQRInTerminal: false, auth: state });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        // 👈 NUEVO: Capturar el QR de Baileys y pasarlo a formato imagen web
        if (qr) {
            qrCodeDataURL = await qrcode.toDataURL(qr);
            console.log('QR generado. Ve a tu enlace de Render para escanearlo.');
        }

        if (connection === 'close') {
            botConnected = false;
            const shouldReconnect = (lastDisconnect?.error)?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) {
                console.log('Reconectando...');
                startBot();
            }
        } else if (connection === 'open') {
            console.log('✅ Bot conectado exitosamente.');
            botConnected = true;
            qrCodeDataURL = ''; // Limpiamos el QR una vez conectado
        }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        const m = messages[0];
        if (!m.message || m.key.fromMe) return;

        const from = m.key.remoteJid;
        const isGroup = from.endsWith('@g.us');
        const sender = isGroup ? m.key.participant : from;
        const body = m.message.conversation || m.message.extendedTextMessage?.text || '';
        
        if (!body.startsWith('.')) return;

        const args = body.slice(1).trim().split(/ +/);
        const command = args.shift().toLowerCase();
        const db = loadDB();

        async function isAdmin() {
            if (!isGroup) return false;
            try {
                const metadata = await sock.groupMetadata(from);
                const participant = metadata.participants.find(p => p.id === sender);
                return participant && (participant.admin === 'admin' || participant.admin === 'superadmin');
            } catch (e) {
                return false;
            }
        }

        // === COMANDOS GENERALES / CLIENTES ===

        if (command === 'menu' || command === 'tienda') {
            let text = `🛒 *MENÚ DE TIENDA SAMANTHA*\n\n👤 *Tu Saldo:* $${db.saldos[sender] || 0} MXN\n\n📦 *Productos disponibles:*\n`;
            const productos = Object.keys(db.precios);
            if (productos.length === 0) {
                text += `_No hay productos registrados aún._\n`;
            } else {
                productos.forEach(p => {
                    const precio = db.precios[p];
                    const cantStock = (db.stock[p] || []).length;
                    text += `• *${p.toUpperCase()}* - $${precio} MXN (Stock: ${cantStock})\n`;
                });
            }
            text += `\n💡 *Comandos disponibles:*\n`;
            text += `• \`.comprar <producto>\` - Comprar cuenta\n`;
            text += `• \`.saldo\` - Ver tu saldo\n`;
            text += `• \`.stock\` - Ver inventario\n`;
            text += `• \`.pago\` - Ver métodos de pago\n`;
            await sock.sendMessage(from, { text }, { quoted: m });
        }

        else if (command === 'saldo') {
            const saldo = db.saldos[sender] || 0;
            await sock.sendMessage(from, { text: `💰 Tu saldo actual es: *$${saldo} MXN*` }, { quoted: m });
        }

        else if (command === 'stock') {
            let text = `📦 *INVENTARIO DISPONIBLE:*\n\n`;
            for (const p in db.precios) {
                const cant = (db.stock[p] || []).length;
                text += `• *${p.toUpperCase()}*: ${cant} disponibles\n`;
            }
            await sock.sendMessage(from, { text }, { quoted: m });
        }

        else if (command === 'pago') {
            const infoPago = `💳 *MÉTODOS DE PAGO - TIENDA SAMANTHA*\n\nAquí puedes realizar tus depósitos:\n\n📍 *Banco:* [Escribe aquí tu banco]\n🔢 *Cuenta:* [Escribe aquí tu número de cuenta]\n👤 *Titular:* [Escribe tu nombre]\n\nRecuerda enviar tu comprobante a un administrador para acreditar tu saldo.`;
            await sock.sendMessage(from, { text: infoPago }, { quoted: m });
        }

        else if (command === 'comprar') {
            const producto = args[0]?.toLowerCase();
            if (!producto) {
                return sock.sendMessage(from, { text: `❌ Usa: \`.comprar <producto>\`` }, { quoted: m });
            }

            if (!db.precios[producto]) {
                return sock.sendMessage(from, { text: `❌ El producto *${producto}* no existe en el catálogo.` }, { quoted: m });
            }

            const precio = db.precios[producto];
            const userSaldo = db.saldos[sender] || 0;

            if (userSaldo < precio) {
                return sock.sendMessage(from, { text: `❌ Saldo insuficiente. Cuesta $${precio} MXN y tu saldo es de $${userSaldo} MXN.` }, { quoted: m });
            }

            if (!db.stock[producto] || db.stock[producto].length === 0) {
                return sock.sendMessage(from, { text: `❌ Agotado. No hay stock disponible para *${producto}*.` }, { quoted: m });
            }

            db.saldos[sender] -= precio;
            const cuentaEntregada = db.stock[producto].shift();
            db.historial_ventas.push({ producto, fecha: obtenerFecha(), comprador: sender });
            saveDB(db);

            const reglas = `📜 *REGLAS DE SAMANTHA LA HACKER:*
1- Prohibido cambiar correo y contraseña, no podrás y te quitaré cuenta y derecho a reclamar.
2- No comprar canales adicionales.
3- Usar solo 1 dispositivo por cada perfil que adquiriste.
4- Pagar puntual en la fecha que se vence.`;

            await sock.sendMessage(sender, {
                text: `🎉 *¡COMPRA EXITOSA!* (${obtenerFecha()})\n\n📦 *Producto:* ${producto.toUpperCase()}\n🔑 *Credenciales:*\n\`${cuentaEntregada}\`\n\n${reglas}\n\nGracias por comprar en Samantha Store.`
            });

            await sock.sendMessage(from, {
                text: `✅ *Compra realizada.* Te hemos enviado las credenciales por mensaje privado. Saldo restante: *$${db.saldos[sender]} MXN*.`
            }, { quoted: m });
        }

        // === COMANDOS DE ADMINISTRADORES ===

        else if (command === 'addsaldo') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            const mentioned = m.message.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
            const monto = parseInt(args[1] || args[0]);

            if (!mentioned || isNaN(monto)) {
                return sock.sendMessage(from, { text: `❌ Usa: \`.addsaldo @usuario <monto>\`` }, { quoted: m });
            }

            db.saldos[mentioned] = (db.saldos[mentioned] || 0) + monto;
            saveDB(db);

            await sock.sendMessage(from, { 
                text: `✅ Se agregaron *$${monto} MXN* al saldo de @${mentioned.split('@')[0]}`, 
                mentions: [mentioned] 
            }, { quoted: m });
        }

        else if (command === 'addstock') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            const producto = args[0]?.toLowerCase();
            const cuenta = args.slice(1).join(' ');

            if (!producto || !cuenta) {
                return sock.sendMessage(from, { text: `❌ Usa: \`.addstock <producto> <correo:contraseña>\`` }, { quoted: m });
            }

            if (!db.stock[producto]) db.stock[producto] = [];
            db.stock[producto].push(cuenta);
            saveDB(db);

            await sock.sendMessage(from, { text: `✅ Stock actualizado en *${producto.toUpperCase()}*. Total en stock: ${db.stock[producto].length}` }, { quoted: m });
        }

        else if (command === 'delstock') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            const producto = args[0]?.toLowerCase();
            if (!producto || !db.stock[producto] || db.stock[producto].length === 0) {
                return sock.sendMessage(from, { text: `❌ No hay stock de ese producto para borrar.` }, { quoted: m });
            }
            db.stock[producto].pop();
            saveDB(db);
            await sock.sendMessage(from, { text: `✅ Se ha eliminado una cuenta de ${producto.toUpperCase()}. Quedan ${db.stock[producto].length}.` }, { quoted: m });
        }

        else if (command === 'setprecio') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            const producto = args[0]?.toLowerCase();
            const precio = parseInt(args[1]);

            if (!producto || isNaN(precio)) {
                return sock.sendMessage(from, { text: `❌ Usa: \`.setprecio <producto> <precio>\`` }, { quoted: m });
            }

            db.precios[producto] = precio;
            if (!db.stock[producto]) db.stock[producto] = [];
            saveDB(db);

            await sock.sendMessage(from, { text: `✅ Precio de *${producto.toUpperCase()}* ajustado a *$${precio} MXN*.` }, { quoted: m });
        }

        else if (command === 'ventas') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            const ventas = db.historial_ventas || [];
            let text = `📊 *CONTROL DE VENTAS (Total: ${ventas.length}):*\n\n`;
            ventas.forEach((v, i) => {
                text += `${i+1}. *${v.producto.toUpperCase()}* - Fecha: ${v.fecha}\n`;
            });
            await sock.sendMessage(from, { text: text || `No hay ventas registradas.` }, { quoted: m });
        }

        else if (command === 'abri' || command === 'cerrar') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            const setting = (command === 'abri') ? 'not_announcement' : 'announcement';
            try {
                await sock.groupSettingUpdate(from, setting);
                await sock.sendMessage(from, { text: `✅ Grupo ${command === 'abri' ? 'abierto' : 'cerrado'} correctamente.` }, { quoted: m });
            } catch (e) {
                await sock.sendMessage(from, { text: `❌ Error: Asegúrate de que el bot sea administrador del grupo.` }, { quoted: m });
            }
        }

        else if (command === 'todos') {
            if (!(await isAdmin())) return sock.sendMessage(from, { text: `❌ Solo administradores.` }, { quoted: m });
            try {
                const metadata = await sock.groupMetadata(from);
                const participantes = metadata.participants;
                let mensaje = `📢 *¡ATENCIÓN A TODOS!* 📢\n\n`;
                let mentions = [];
                
                for (let p of participantes) {
                    mensaje += `@${p.id.split('@')[0]} `;
                    mentions.push(p.id);
                }
                
                await sock.sendMessage(from, { text: mensaje, mentions }, { quoted: m });
            } catch (e) {
                await sock.sendMessage(from, { text: `❌ Error al intentar mencionar a todos.` }, { quoted: m });
            }
        }
    });
}

startBot();