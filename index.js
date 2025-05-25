// order-bot/index.js
import {
  Client, GatewayIntentBits, Partials, EmbedBuilder, ButtonBuilder,
  ActionRowBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, ChannelType, AttachmentBuilder, PermissionFlagsBits
} from 'discord.js';
import dotenv from 'dotenv';
import fs from 'fs';
import express from 'express';
dotenv.config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildMembers // <-- เพิ่ม intent นี้
  ],
  partials: [Partials.Channel, Partials.Message]
});

const app = express();
app.get('/', (req, res) => res.send('Bot is alive!'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 Express server listening on port ${PORT}`));

const activeOrders = new Map();
const orderMessages = new Map();
const threadRefs = new Map();
const clientRoles = new Map();
const orderTimers = new Map();
const orderOwners = new Map();
const ownerStoragePath = './orderOwners.json';
const orderStoragePath = './orderMessages.json';

const counterPath = './orderCounter.json';
function loadOrderCounter() {
  try {
    const data = fs.readFileSync(counterPath, 'utf-8');
    return JSON.parse(data).lastOrder;
  } catch {
    return 0;
  }
}
function saveOrderCounter(counter) {
  fs.writeFileSync(counterPath, JSON.stringify({ lastOrder: counter }, null, 2));
}
let orderCounter = loadOrderCounter();

function loadOrderMessages() {
  try {
    const raw = fs.readFileSync(orderStoragePath, 'utf-8');
    const entries = JSON.parse(raw);
    for (const [orderId, messageId] of entries) {
      orderMessages.set(orderId, messageId); // จะเชื่อมกับข้อความจริงใน ready
    }
  } catch {
    console.log('⚠️ ไม่พบ orderMessages.json หรือโหลดไม่สำเร็จ');
  }
}
function saveOrderMessages() {
  const plain = Array.from(orderMessages.entries()).map(([id, msg]) => [id, typeof msg === 'string' ? msg : msg.id]);
  fs.writeFileSync(orderStoragePath, JSON.stringify(plain, null, 2));
}

function loadOrderOwners() {
  try {
    const raw = fs.readFileSync(ownerStoragePath, 'utf-8');
    const entries = JSON.parse(raw);
    for (const [orderId, userId] of entries) {
      orderOwners.set(orderId, userId);
    }
  } catch {
    console.log('⚠️ ไม่พบ orderOwners.json หรือโหลดไม่สำเร็จ');
  }
}

function saveOrderOwners() {
  const plain = Array.from(orderOwners.entries());
  fs.writeFileSync(ownerStoragePath, JSON.stringify(plain, null, 2));
}

const finishedOrdersPath = './finishedOrders.json';
const finishedOrders = []; // Array of { orderId, ownerId, embedData, finishedAt }

function loadFinishedOrders() {
  try {
    const raw = fs.readFileSync(finishedOrdersPath, 'utf-8');
    const arr = JSON.parse(raw);
    finishedOrders.length = 0;
    finishedOrders.push(...arr);
  } catch {
    // ไม่มีไฟล์ ไม่เป็นไร
  }
}
function saveFinishedOrders() {
  fs.writeFileSync(finishedOrdersPath, JSON.stringify(finishedOrders, null, 2));
}

loadOrderMessages();
loadOrderOwners();
loadFinishedOrders();

client.once('ready', async () => {
  setInterval(async () => {
    for (const [orderId, msg] of orderMessages) {
      const isAccepted = activeOrders.has(orderId);
      const created = msg.createdAt || new Date(msg.timestamp);
      const ageMs = Date.now() - created.getTime();
      if (!isAccepted && ageMs > 6 * 60 * 60 * 1000) {
        try {
          await msg.delete();
          const userId = orderOwners.get(orderId);
          if (userId) {
            const user = await client.users.fetch(userId);
            await user.send(`❌ งาน ${orderId} ไม่มีคนรับภายใน 6 ชั่วโมง`);
          }
        } catch {}
        orderMessages.delete(orderId);
        saveOrderMessages();
      }
    }
  }, 60 * 1000);
  console.log(`✅ Logged in as ${client.user.tag}`);

  // ฟังก์ชันเช็คว่ามี embed ที่ title ตรงกันในข้อความล่าสุดของ channel หรือไม่
  async function hasEmbedWithTitle(channel, title) {
    const messages = await channel.messages.fetch({ limit: 10 });
    for (const msg of messages.values()) {
      if (msg.embeds?.length > 0 && msg.embeds.some(e => e.title === title)) {
        return true;
      }
    }
    return false;
  }

  // ส่ง embed ปุ่มฝั่งลูกค้าไป ORDER_CHANNEL_ID
  const customerEmbed = new EmbedBuilder()
    .setTitle('🎮 สั่งงานดีลงานเกม')
    .setDescription('กดปุ่มด้านล่างเพื่อเริ่มสั่งงาน')
    .setColor(0x00AE86);

  const customerRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('order_job').setLabel('📝 สั่งงาน').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('check_orders').setLabel('📋 เช็คสถานะงานของฉัน').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setLabel('📩 แนบหลักฐาน (DM)').setStyle(ButtonStyle.Link).setURL(`https://discord.com/users/${client.user.id}`)
  );

  const customerChannel = await client.channels.fetch(process.env.ORDER_CHANNEL_ID);

  // เชื่อมข้อความจาก ID ในไฟล์ orderMessages.json กลับมาเป็น Message object
  for (const [orderId, msgId] of orderMessages) {
    if (typeof msgId === 'string') {
      try {
        // ใช้ fetch({cache: false}) เพื่อบังคับดึงข้อความล่าสุดจาก Discord API
        const msg = await customerChannel.messages.fetch(msgId, { cache: false });
        orderMessages.set(orderId, msg);
      } catch (err) {
        // ถ้าไม่เจอใน customerChannel ให้ลองหาใน channel อื่น (เช่น job_channel)
        try {
          const jobChannel = await client.channels.fetch(process.env.JOB_CHANNEL_ID);
          const msg = await jobChannel.messages.fetch(msgId, { cache: false });
          orderMessages.set(orderId, msg);
        } catch (err2) {
          // ถ้ายังไม่เจอจริงๆ ค่อยลบออกจากแคช
          console.warn(`⚠️ ไม่พบข้อความของคำสั่ง ${orderId} (messageId: ${msgId}) ในทุก channel, ลบออกจากแคช`);
          orderMessages.delete(orderId);
        }
      }
    }
  }
  saveOrderMessages(); // อัปเดตไฟล์หลังเชื่อม object จริง

  if (!(await hasEmbedWithTitle(customerChannel, '🎮 สั่งงานดีลงานเกม'))) {
    await customerChannel.send({ embeds: [customerEmbed], components: [customerRow] });
  }

  // ส่ง embed ปุ่มฝั่งผู้รับจ้างไป FREELANCER_CHANNEL_ID
  const freelancerEmbed = new EmbedBuilder()
    .setTitle('🧑‍🔧 เมนูสำหรับผู้รับจ้าง')
    .setDescription('ใช้ฟีเจอร์สำหรับผู้รับจ้าง เช่น ตรวจสอบงาน สมัครเป็นผู้รับจ้าง')
    .setColor(0x3366ff);

  const freelancerRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('check_taken').setLabel('📋 งานที่ฉันรับ').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('check_available').setLabel('📂 งานที่ยังไม่มีคนรับ').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('register_worker').setLabel('📨 สมัครเป็นผู้รับจ้าง').setStyle(ButtonStyle.Primary)
  );

  const freelancerChannel = await client.channels.fetch(process.env.FREELANCER_CHANNEL_ID);
  if (!(await hasEmbedWithTitle(freelancerChannel, '🧑‍🔧 เมนูสำหรับผู้รับจ้าง'))) {
    await freelancerChannel.send({ embeds: [freelancerEmbed], components: [freelancerRow] });
  }
});

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isButton()) {
      // ลบซ้ำออก (ประกาศไว้แล้วก่อนหน้า)

      if (interaction.customId === 'order_job') {
        const modal = new ModalBuilder()
          .setCustomId('job_modal')
          .setTitle('📝 ฟอร์มสั่งงาน')
          .addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('job_type')
                .setLabel('ประเภทงาน (เช่น เก็บเวล, ลงดัน)')
                .setStyle(TextInputStyle.Short)
                .setRequired(true)
            ),
            new ActionRowBuilder().addComponents(
              new TextInputBuilder()
                .setCustomId('job_detail')
                .setLabel('รายละเอียดงาน (เช่น จากเวล 1 ไป 30)')
                .setStyle(TextInputStyle.Paragraph)
                .setRequired(true)
            )
          );
        return interaction.showModal(modal);
      }

      if (interaction.customId === 'register_worker') {
        const agreement = new EmbedBuilder()
          .setTitle('📜 ข้อตกลงผู้รับจ้าง')
          .setDescription('โปรดอ่านข้อตกลงก่อนสมัคร แล้วคลิกปุ่มด้านล่างเพื่อกรอกฟอร์ม')
          .setColor(0x3399ff);

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('apply_worker')
            .setLabel('✍️ กรอกฟอร์มสมัคร')
            .setStyle(ButtonStyle.Success)
        );

        try {
          await interaction.user.send({ embeds: [agreement], components: [row] });
          await interaction.reply({ content: '📨 ส่งปุ่มสมัครไปทาง DM แล้ว กรุณาตรวจสอบ', ephemeral: true });
        } catch {
          await interaction.reply({ content: '❌ ไม่สามารถส่ง DM ได้ กรุณาเปิด DM กับบอท', ephemeral: true });
        }
      }

      if (interaction.customId === 'apply_worker') {
        const modal = new ModalBuilder()
          .setCustomId('worker_apply_modal')
          .setTitle('✍️ สมัครเป็นผู้รับจ้าง')
          .addComponents(
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('ชื่อเล่น').setStyle(TextInputStyle.Short).setRequired(true)),
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('skill').setLabel('ความถนัด').setStyle(TextInputStyle.Short).setRequired(true)),
            new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('free_time').setLabel('เวลาว่าง').setStyle(TextInputStyle.Short).setRequired(true))
          );
        return interaction.showModal(modal);
      }
      let action, orderId;
      if (interaction.customId.includes('_')) {
        [action, orderId] = interaction.customId.split('_');
      }

      if (action === 'cancel') {
        // ปุ่มนี้จะกดได้เฉพาะใน DM ลูกค้า
        const dmMsg = orderMessages.get(`${orderId}_dm`);
        if (!dmMsg || orderOwners.get(orderId) !== interaction.user.id) {
          if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({ content: '❌ คุณไม่มีสิทธิ์ยกเลิกงานนี้', ephemeral: true });
          }
          return;
        }
        if (activeOrders.has(orderId)) {
          if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({ content: '❌ งานนี้มีคนรับไปแล้ว ยกเลิกไม่ได้', ephemeral: true });
          }
          return;
        }
        // ลบข้อความใน worker channel ด้วย
        const workerMsg = orderMessages.get(orderId);
        if (workerMsg) await workerMsg.delete().catch(() => null);
        await dmMsg.delete().catch(() => null);
        orderMessages.delete(orderId);
        orderMessages.delete(`${orderId}_dm`);
        saveOrderMessages();
        orderOwners.delete(orderId);
        saveOrderOwners();
        clearTimeout(orderTimers.get(orderId));
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: `✅ ยกเลิกงาน ${orderId} เรียบร้อยแล้ว`, ephemeral: true });
        }
        return;
      }

      if (action === 'accept') {
        await interaction.deferReply({ ephemeral: true });
        if (activeOrders.has(orderId)) {
          // --- ปิดปุ่มรับงานใน message ด้วย ---
          const msg = orderMessages.get(orderId);
          if (msg && msg.components?.length > 0) {
            const row = new ActionRowBuilder().addComponents(
              msg.components[0].components.map(btn =>
                btn.customId === `accept_${orderId}`
                  ? ButtonBuilder.from(btn).setDisabled(true)
                  : ButtonBuilder.from(btn)
              )
            );
            await msg.edit({ components: [row] });
          }
          // --- จบปิดปุ่ม ---
          return interaction.editReply({ content: '❌ งานนี้มีคนรับไปแล้ว' }); // ต้อง return ทันที
        }
        // --- เพิ่มดึง guild และ role ---
        const guild = client.guilds.cache.get(interaction.guildId || process.env.GUILD_ID);
        if (!guild) return interaction.editReply({ content: 'ไม่พบเซิร์ฟเวอร์' });
        const role = guild.roles.cache.get(process.env.WORKER_ROLE_ID);
        // --- จบเพิ่ม ---

        activeOrders.set(orderId, interaction.user.id);
        clearTimeout(orderTimers.get(orderId));
        orderTimers.delete(orderId);

        const message = orderMessages.get(orderId);
        if (!message || !message.embeds || message.embeds.length === 0) {
          return interaction.editReply({ content: 'ไม่พบข้อมูลงานหรือ embed ผิดพลาด' });
        }
        // --- แก้ไขตรงนี้: ใช้ EmbedBuilder.from() ---
        const embed = EmbedBuilder.from(message.embeds[0]);
        const clientId = orderOwners.get(orderId);

        // --- อัปเดต embed สถานะและชื่อผู้รับงาน ---
        embed.data.fields = (embed.data.fields || []).filter(f => f.name !== 'สถานะ' && f.name !== 'ผู้รับงาน');
        embed.addFields(
          { name: 'สถานะ', value: '🟢 มีผู้รับงานแล้ว', inline: false },
          { name: 'ผู้รับงาน', value: `<@${interaction.user.id}>`, inline: false }
        );
        await message.edit({ embeds: [embed] });
        saveOrderMessages(); // <-- ยืนยันการ save ทุกครั้งที่แก้ไข message

        // --- เพิ่มให้ลูกค้ายกเลิกไม่ได้หลังมีคนรับ ---
        // (ไม่ต้องแก้ไขตรงนี้ เพราะปุ่ม cancel เช็ค activeOrders อยู่แล้ว)
        // --- จบ ---

        // --- สร้างเทรดและดึงสมาชิกเข้า ---
        try {
          const orderChannel = await client.channels.fetch(process.env.ORDER_CHANNEL_ID);
          const thread = await orderChannel.threads.create({
            name: `งาน ${orderId}`,
            autoArchiveDuration: 1440,
            type: ChannelType.PrivateThread
          });
          threadRefs.set(orderId, thread);
          await thread.members.add(interaction.user.id);
          if (clientId) await thread.members.add(clientId);
          await thread.members.add(process.env.ADMIN_USER_ID);
          await thread.send('👋 ยินดีต้อนรับ! กรุณาคุยรายละเอียดงานในช่องนี้ เช่น เวลานัด เริ่มงาน ฯลฯ');
        } catch (err) {
          // ถ้า error ให้แจ้งใน reply
          return interaction.editReply({ content: 'เกิดข้อผิดพลาดในการสร้างเทรดหรือดึงสมาชิกเข้า' });
        }
        // --- จบเทรด ---

        // --- แจ้งแอดมินและลูกค้า ---
        try {
          const admin = await client.users.fetch(process.env.ADMIN_USER_ID);
          await admin.send({
            content: `📩 งาน ${orderId} มีคนรับแล้ว: <@${interaction.user.id}>`,
            components: [new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId(`confirm_${orderId}`).setLabel('✅ ยืนยันการชำระเงิน').setStyle(ButtonStyle.Success))]
          });

          if (clientId) {
            const user = await client.users.fetch(clientId);
            await user.send({
              content: `📌 งาน ${orderId} มีผู้รับแล้ว: <@${interaction.user.id}>\nกรุณาแนบหลักฐานเพื่อดำเนินการต่อ`
            });
          }
        } catch (err) {
          // ไม่ต้อง throw error ให้ไปต่อ
        }
        // --- จบแจ้งเตือน ---

        return interaction.editReply({ content: `✅ รับงาน ${orderId} แล้ว`, ephemeral: true });
      }

      if (action === 'confirm') {
        const msg = orderMessages.get(orderId);
        if (msg && msg.embeds && msg.embeds.length > 0) {
          // --- แก้ไขตรงนี้ ---
          const embed = EmbedBuilder.from(msg.embeds[0]);
          embed.data.fields = embed.data.fields.map(f =>
            f.name === 'สถานะ' ? { name: 'สถานะ', value: '🟢 แอดมินยืนยันการชำระเงินแล้ว' } : f
          );

          // ป้องกัน error: ตรวจสอบว่ามี originalRow ก่อน
          const originalRow = msg.components?.[0];
          let newRow;
          if (originalRow) {
            // เพิ่มปุ่ม done เข้าไปใน row เดิม (ถ้ายังไม่มี)
            const hasDone = originalRow.components.some(
              btn => btn.customId === `done_${orderId}`
            );
            if (!hasDone) {
              newRow = new ActionRowBuilder().addComponents(
                ...originalRow.components,
                new ButtonBuilder().setCustomId(`done_${orderId}`).setLabel('📦 เสร็จสิ้นงาน').setStyle(ButtonStyle.Secondary)
              );
            } else {
              newRow = originalRow;
            }
            await msg.edit({ embeds: [embed], components: [newRow] });
          } else {
            // fallback: สร้าง row ใหม่เฉพาะปุ่ม done
            newRow = new ActionRowBuilder().addComponents(
              new ButtonBuilder().setCustomId(`done_${orderId}`).setLabel('📦 เสร็จสิ้นงาน').setStyle(ButtonStyle.Secondary)
            );
            await msg.edit({ embeds: [embed], components: [newRow] });
          }
        }
        return interaction.reply({ content: '✅ ยืนยันการชำระเงินแล้ว', ephemeral: true }); // ต้อง return ทันที
      }

      if (action === 'done') {
        if (activeOrders.get(orderId) !== interaction.user.id) {
          return interaction.reply({ content: '❌ คุณไม่ใช่ผู้รับงานนี้ จึงไม่สามารถกดเสร็จสิ้นงานได้', ephemeral: true });
        }
        const thread = threadRefs.get(orderId);
        const message = orderMessages.get(orderId);
        const clientId = orderOwners.get(orderId);
        if (clientId) {
          const user = await client.users.fetch(clientId);
          await user.send({
            content: `✅ งาน ${orderId} เสร็จสิ้นแล้ว ขอบคุณที่ใช้บริการ! หากมีข้อสงสัยเพิ่มเติมสามารถติดต่อแอดมินได้ตลอดเวลา`,
            embeds: [new EmbedBuilder().setTitle(`📦 งาน ${orderId} เสร็จสิ้น`).setColor(0x00cc66)]
          });

          const roleId = clientRoles.get(clientId);
          if (roleId) {
            const guild = interaction.guild;
            const member = await guild.members.fetch(clientId).catch(() => null);
            const role = guild.roles.cache.get(roleId);
            if (member && role) await member.roles.remove(role);
            if (role) await role.delete();
            clientRoles.delete(clientId);
          }
        }
        if (thread) await thread.delete();
        if (message && message.embeds && message.embeds.length > 0) {
          const embed = message.embeds[0];
          embed.data.fields = embed.data.fields.map(f => f.name === 'สถานะ' ? { name: 'สถานะ', value: '✅ งานนี้เสร็จสิ้นแล้ว' } : f);
          await message.edit({ embeds: [embed] });

          // --- เพิ่มบันทึกงานเสร็จสิ้นลง finishedOrders ---
          finishedOrders.push({
            orderId,
            ownerId: clientId,
            embedData: embed.data,
            finishedAt: Date.now()
          });
          saveFinishedOrders(); // <-- เพิ่มตรงนี้
          // --- จบเพิ่ม finishedOrders ---
        }
        activeOrders.delete(orderId);
        orderMessages.delete(orderId);
        orderMessages.delete(`${orderId}_dm`);
        saveOrderMessages(); // <-- เพิ่มตรงนี้
        orderOwners.delete(orderId);
        saveOrderOwners(); // <-- เพิ่มตรงนี้
        // *** ไม่ต้องลดหรือ reset orderCounter ***
        // *** ไม่ต้องแก้ไขไฟล์ orderCounter.json ตรงนี้ ***
        return interaction.reply({ content: '✅ งานเสร็จสมบูรณ์', ephemeral: true });
      }
      // ลบซ้ำออก (ประกาศไว้แล้วก่อนหน้า)

      if (action === 'approve') {
        // ป้องกันการกดซ้ำ: ถ้าปุ่มถูก disable แล้ว ให้แจ้งว่า "กดยืนยันไปแล้ว"
        if (interaction.message && interaction.message.components?.length > 0) {
          const btn = interaction.message.components[0].components[0];
          if (btn.disabled) {
            return interaction.reply({ content: '✅ กดยืนยันไปแล้ว', ephemeral: true });
          }
        }
        try {
          const user = await client.users.fetch(orderId);
          await user.send('✅ คุณได้รับการอนุมัติให้เป็นผู้รับจ้างแล้ว!');
          await interaction.reply({ content: '✅ อนุมัติผู้สมัครแล้ว', ephemeral: true });

          // disable ปุ่มในข้อความเดิม
          if (interaction.message && interaction.message.components?.length > 0) {
            const disabledRow = new ActionRowBuilder().addComponents(
              interaction.message.components[0].components.map(btn =>
                ButtonBuilder.from(btn).setDisabled(true)
              )
            );
            await interaction.message.edit({ components: [disabledRow] });
          }
        } catch {
          await interaction.reply({ content: '❌ ไม่สามารถส่งข้อความถึงผู้สมัครได้', ephemeral: true });
        }
      }

      // เพิ่ม handler สำหรับปุ่ม "เช็คสถานะงานของฉัน"
      if (interaction.customId === 'check_orders') {
        const userId = interaction.user.id;
        const embeds = [];
        // งานที่ยังไม่เสร็จ (orderOwners + orderMessages)
        for (const [orderId, ownerId] of orderOwners) {
          if (ownerId === userId) {
            const msg = orderMessages.get(orderId);
            if (msg && msg.embeds && msg.embeds.length > 0) {
              // Clone embed เพื่อไม่แก้ไขต้นฉบับ
              const origEmbed = msg.embeds[0];
              const embed = EmbedBuilder.from(origEmbed);
              // เพิ่ม field สถานะล่าสุด
              let status = '🕓 รอผู้รับงาน';
              if (activeOrders.has(orderId)) status = '🟢 มีผู้รับงานแล้ว';
              // ลบ field 'สถานะ' เดิม (ถ้ามี)
              embed.data.fields = (embed.data.fields || []).filter(f => f.name !== 'สถานะ');
              embed.addFields({ name: 'สถานะ', value: status, inline: false });
              embeds.push(embed);
            }
          }
        }
        // งานที่เสร็จสิ้นใน 24 ชม. (finishedOrders)
        const now = Date.now();
        for (const entry of finishedOrders) {
          if (entry.ownerId === userId && now - entry.finishedAt <= 24 * 60 * 60 * 1000) {
            // สร้าง Embed ใหม่จาก embedData
            const embed = EmbedBuilder.from(entry.embedData);
            // ลบ field 'สถานะ' เดิม (ถ้ามี)
            embed.data.fields = (embed.data.fields || []).filter(f => f.name !== 'สถานะ');
            embed.addFields({ name: 'สถานะ', value: '✅ งานนี้เสร็จสิ้นแล้ว', inline: false });
            // เพิ่ม timestamp เสร็จสิ้น
            embed.setFooter({ text: `เสร็จสิ้นเมื่อ: ${new Date(entry.finishedAt).toLocaleString()}` });
            embeds.push(embed);
          }
        }
        if (embeds.length === 0) {
          return interaction.reply({ content: '📭 คุณยังไม่มีงานที่สั่งไว้', ephemeral: true });
        }
        return interaction.reply({ embeds, ephemeral: true });
      }

      if (interaction.customId === 'check_taken') {
        if (!interaction.member.roles.cache.has(process.env.WORKER_ROLE_ID)) {
          return interaction.reply({ content: '❌ เฉพาะผู้รับจ้างที่ได้รับอนุมัติเท่านั้นจึงจะสามารถดูงานที่รับไว้ได้', ephemeral: true });
        }
        if (orderMessages.size === 0 || activeOrders.size === 0) {
          return interaction.reply({ content: '📭 คุณยังไม่มีงานที่รับไว้', ephemeral: true });
        }

        const embeds = [];
        for (const [orderId, userId] of activeOrders) {
          if (userId === interaction.user.id) {
            const msg = orderMessages.get(orderId);
            if (msg && msg.embeds && msg.embeds.length > 0) embeds.push(msg.embeds[0]);
          }
        }
        if (embeds.length === 0) {
          return interaction.reply({ content: '📭 คุณยังไม่มีงานที่รับไว้', ephemeral: true });
        }

        await interaction.reply({ embeds, ephemeral: true });
        return;
      }

      if (interaction.customId === 'check_available') {
        // --- เพิ่มเช็ค role worker ---
        if (!interaction.member.roles.cache.has(process.env.WORKER_ROLE_ID)) {
          return interaction.reply({ content: '❌ เฉพาะผู้รับจ้างที่ได้รับอนุมัติเท่านั้นจึงจะสามารถดูงานที่ยังไม่มีคนรับได้', ephemeral: true });
        }
        // --- จบเพิ่ม ---

        // คำสั่งนี้จะส่งไปยัง JOB_CHANNEL_ID
        const jobChannel = await client.channels.fetch(process.env.JOB_CHANNEL_ID);
        const messages = await jobChannel.messages.fetch({ limit: 20 });

        const embeds = [];
        for (const msg of messages.values()) {
          if (!msg.embeds || msg.embeds.length === 0) continue;
          // --- แก้ไขตรงนี้ ---
          const embed = EmbedBuilder.from(msg.embeds[0]);
          const orderId = embed.footer?.text;
          // --- เฉพาะงานที่ยังไม่มีคนรับเท่านั้น ---
          if (!orderId || activeOrders.has(orderId)) continue;
          const ownerId = orderOwners.get(orderId);
          const status = 'ยังไม่มีคนรับ';

          // Clone embed เพื่อไม่แก้ไขต้นฉบับ
          const newEmbed = EmbedBuilder.from(embed);
          // ลบ field เดิมที่ชื่อ 'ผู้ว่าจ้าง' และ 'สถานะ'
          newEmbed.data.fields = (newEmbed.data.fields || []).filter(f => !['ผู้ว่าจ้าง', 'สถานะ'].includes(f.name));
          newEmbed.addFields(
            { name: 'ผู้ว่าจ้าง', value: ownerId ? `<@${ownerId}>` : 'ไม่ระบุ', inline: true },
            { name: 'สถานะ', value: status, inline: true }
          );
          embeds.push(newEmbed);
        }

        if (embeds.length === 0) {
          return interaction.reply({ content: '📭 ขณะนี้ไม่มีงานว่าง', ephemeral: true });
        }

        await interaction.reply({ embeds, ephemeral: true });
        return; // ต้อง return ทันที
      }
    }

    if (interaction.isModalSubmit()) {
      // ลบซ้ำออก (ประกาศไว้แล้วก่อนหน้า)
      if (interaction.customId === 'job_modal') {
        const jobType = interaction.fields.getTextInputValue('job_type');
        const jobDetail = interaction.fields.getTextInputValue('job_detail');

        orderCounter++;
        saveOrderCounter(orderCounter); // <-- save ทุกครั้งที่เพิ่ม order ใหม่

        const orderId = `ORDER${String(orderCounter).padStart(4, '0')}`;
        orderOwners.set(orderId, interaction.user.id);
        saveOrderOwners(); // <-- เพิ่มตรงนี้

        // Embed สำหรับ worker channel (งานว่าง)
        const workerEmbed = new EmbedBuilder()
          .setTitle(`🎉 งานใหม่จาก <@${interaction.user.id}>`)
          .setDescription(`ประเภทงาน: ${jobType}\nรายละเอียด: ${jobDetail}`)
          .setColor(0x00AE86)
          .setFooter({ text: orderId })
          .addFields({ name: 'สถานะ', value: '🕓 รอผู้รับงาน', inline: false });

        const workerRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`accept_${orderId}`).setLabel('✅ รับงานนี้').setStyle(ButtonStyle.Success)
        );
        const jobChannel = await client.channels.fetch(process.env.JOB_CHANNEL_ID);
        const workerMsg = await jobChannel.send({ embeds: [workerEmbed], components: [workerRow] });

        // ส่ง embed งาน (พร้อมปุ่มยกเลิก) ไป DM ลูกค้า
        const cancelRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`cancel_${orderId}`).setLabel('❌ ยกเลิกงาน').setStyle(ButtonStyle.Danger)
        );
        try {
          const user = await client.users.fetch(interaction.user.id);
          const dmMsg = await user.send({ embeds: [workerEmbed], components: [cancelRow] });
          orderMessages.set(orderId, workerMsg); // สำหรับ worker channel (งานว่าง)
          orderMessages.set(`${orderId}_dm`, dmMsg); // สำหรับ DM ลูกค้า (ยกเลิก)
          saveOrderMessages(); // <-- เพิ่มตรงนี้
          // แจ้งลูกค้าด้วย embed แบบ ephemeral (เห็นคนเดียว)
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle('✅ สั่งงานเรียบร้อยแล้ว')
                .setDescription(`งาน ID: ${orderId}\nตรวจสอบรายละเอียดและยกเลิกงานได้ใน DM ของคุณ\n\nหากต้องการเช็คสถานะงาน ให้ใช้ปุ่ม "เช็คสถานะงานของฉัน"`)
                .setColor(0x00AE86)
            ],
            ephemeral: true
          });
        } catch {
          orderMessages.set(orderId, workerMsg);
          // --- เพิ่ม saveOrderOwners() ตรงนี้ ---
          saveOrderMessages();
          saveOrderOwners();
          // --- จบเพิ่ม ---
          await interaction.reply({
            embeds: [
              new EmbedBuilder()
                .setTitle('✅ สั่งงานเรียบร้อยแล้ว')
                .setDescription(`งาน ID: ${orderId}\n(ไม่สามารถส่ง DM ได้)\n\nหากต้องการเช็คสถานะงาน ให้ใช้ปุ่ม "เช็คสถานะงานของฉัน"`)
                .setColor(0x00AE86)
            ],
            ephemeral: true
          });
        }
      }

      if (interaction.customId === 'worker_apply_modal') {
        const name = interaction.fields.getTextInputValue('name');
        const skill = interaction.fields.getTextInputValue('skill');
        const freeTime = interaction.fields.getTextInputValue('free_time');

        const workerId = interaction.user.id;
        const embed = new EmbedBuilder()
          .setTitle('📋 สมัครเป็นผู้รับจ้าง')
          .setDescription(`ชื่อเล่น: ${name}\nความถนัด: ${skill}\nเวลาว่าง: ${freeTime}`)
          .setColor(0x3399ff)
          .setFooter({ text: workerId });

        const row = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`approve_${workerId}`).setLabel('✅ อนุมัติ').setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`reject_${workerId}`).setLabel('❌ ปฏิเสธ').setStyle(ButtonStyle.Danger)
        );

        // เปลี่ยนจาก fetch channel เป็น fetch user แล้วส่ง DM
        try {
          const adminUser = await client.users.fetch(process.env.ADMIN_USER_ID);
          await adminUser.send({ embeds: [embed], components: [row] });
          await interaction.reply({ content: '📨 ส่งข้อมูลการสมัครไปยังแอดมินแล้ว', ephemeral: true });
        } catch (err) {
          await interaction.reply({ content: '❌ ไม่สามารถส่งข้อมูลไปยังแอดมินได้', ephemeral: true });
        }
      }
    }
  } catch (err) {
    // ป้องกัน error หลุดออกมา
    console.error('Interaction handler error:', err);
    if (!interaction.replied && !interaction.deferred) {
      try {
        await interaction.reply({ content: 'เกิดข้อผิดพลาดบางอย่าง กรุณาลองใหม่', ephemeral: true });
      } catch {}
    }
  }
});

// 1. ตรวจสอบการ fetch message จาก orderMessages
// - ถ้า message ถูกลบจาก Discord channel จริง จะไม่สามารถ restore ได้หลังรีสตาร์ท (orderMessages จะลบออกจากแคช)
// - ถ้า orderMessages.json กับ channel ไม่ตรง (เช่น เปลี่ยน ORDER_CHANNEL_ID/JOB_CHANNEL_ID) จะหา message ไม่เจอ

// 2. การใช้ setInterval สำหรับลบ order ที่หมดอายุ
// - ถ้า message ใน orderMessages เป็น string (id) ยังไม่ได้เชื่อมกับ Message object จะเกิด error ที่ msg.createdAt
// - ต้องแน่ใจว่าใน ready ทุก msg ใน orderMessages เป็น Message object ก่อน setInterval ทำงาน

// 3. การใช้ orderOwners
// - ถ้า orderOwners ไม่มีค่า userId สำหรับ orderId นั้น จะไม่สามารถ DM แจ้งเตือนลูกค้าได้ (แต่ไม่ error ร้ายแรง)

// 4. การใช้ ADMIN_CHANNEL_ID
// - ถ้า process.env.ADMIN_CHANNEL_ID ไม่ถูกตั้งค่า หรือ channel id ผิด จะ error ตอนสมัคร worker

// 5. การใช้ JOB_CHANNEL_ID
// - ถ้า process.env.JOB_CHANNEL_ID ไม่ถูกตั้งค่า หรือ channel id ผิด จะ error ตอน check_available

// 6. การ reply interaction หลายครั้ง
// - ต้องแน่ใจว่าแต่ละ interaction มี reply หรือ return ไม่ซ้อนกัน

// 7. Express server
// - ไม่มีผลกับ Discord bot แต่ถ้า PORT ซ้ำกับ process อื่นจะ error

// 8. การใช้ .embeds[0] โดยไม่เช็คว่ามี embed จริงหรือไม่
// - ถ้า message ไม่มี embed จะ error

// 9. การ push field ซ้ำใน check_available
// - ถ้า fetch message เดิมซ้ำหลายรอบ จะ push field เดิมซ้ำ (ควร clone embed หรือ reset fields ก่อน push ใหม่)

// 10. การใช้ orderId ที่แตกต่างกัน (ORDERxxxx กับ #xxx)
// - ต้องใช้รูปแบบเดียวกันทั้งระบบ ไม่งั้น map จะไม่ตรง

// 11. การใช้ await interaction.reply กับ await interaction.editReply
// - ต้องแน่ใจว่าใช้ถูก context (deferReply ก่อน editReply เท่านั้น)

client.login(process.env.BOT_TOKEN);

// เพิ่ม global error handler สำหรับ client
client.on('error', (err) => {
  console.error('Discord client error:', err);
});

// เพิ่ม process-level handler สำหรับ unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});
