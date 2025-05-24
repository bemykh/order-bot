// order-bot/index.js
import {
  Client, GatewayIntentBits, Partials, EmbedBuilder, ButtonBuilder,
  ActionRowBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, ChannelType, AttachmentBuilder, PermissionFlagsBits
} from 'discord.js';
import dotenv from 'dotenv';
import fs from 'fs';
dotenv.config();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages
  ],
  partials: [Partials.Channel, Partials.Message]
});

const activeOrders = new Map();
const orderMessages = new Map();
const threadRefs = new Map();
const clientRoles = new Map();
const orderTimers = new Map();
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
  // ต้องเช็คว่า msg เป็น object (Message) หรือ string (id)
  const plain = Array.from(orderMessages.entries()).map(([id, msg]) => [id, typeof msg === 'string' ? msg : msg.id]);
  fs.writeFileSync(orderStoragePath, JSON.stringify(plain, null, 2));
}

loadOrderMessages();

client.once('ready', async () => {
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
      const msg = orderMessages.get(orderId);
      if (!msg || msg.embeds[0]?.footer?.text !== interaction.user.id) {
        return interaction.reply({ content: '❌ คุณไม่มีสิทธิ์ยกเลิกงานนี้', ephemeral: true });
      }
      if (activeOrders.has(orderId)) {
        return interaction.reply({ content: '❌ งานนี้มีคนรับไปแล้ว ยกเลิกไม่ได้', ephemeral: true });
      }
      await msg.delete().catch(() => null);
      orderMessages.delete(orderId);
      clearTimeout(orderTimers.get(orderId));
      return interaction.reply({ content: `✅ ยกเลิกงาน ${orderId} เรียบร้อยแล้ว`, ephemeral: true });
    }

    if (action === 'accept') {
      await interaction.deferReply({ ephemeral: true });
      if (activeOrders.has(orderId)) {
        return interaction.editReply({ content: '❌ งานนี้มีคนรับไปแล้ว' });
      }
      activeOrders.set(orderId, interaction.user.id);
      clearTimeout(orderTimers.get(orderId));
      orderTimers.delete(orderId);

      const message = orderMessages.get(orderId);
      const embed = message.embeds[0];
      const clientId = embed?.footer?.text;
      if (!clientId) return interaction.editReply({ content: 'ไม่พบข้อมูลผู้ว่าจ้าง' });

      embed.data.fields = embed.data.fields.map(f => f.name === 'สถานะ'
        ? { name: 'สถานะ', value: `🟡 มีผู้รับงานแล้ว: <@${interaction.user.id}>` } : f);
      await message.edit({ embeds: [embed], components: message.components });

      const guild = interaction.guild;
      const role = await guild.roles.create({ name: orderId });
      await interaction.member.roles.add(role);
      const clientMember = await guild.members.fetch(clientId).catch(() => null);
      if (clientMember) await clientMember.roles.add(role);
      clientRoles.set(clientId, role.id);

      const orderChannel = await client.channels.fetch(process.env.ORDER_CHANNEL_ID);
      const thread = await orderChannel.threads.create({
        name: `งาน ${orderId}`,
        autoArchiveDuration: 1440,
        type: ChannelType.PrivateThread
      });
      threadRefs.set(orderId, thread);
      await thread.members.add(interaction.user.id);
      if (clientMember) await thread.members.add(clientId);
      await thread.members.add(process.env.ADMIN_USER_ID);
      await thread.send('👋 ยินดีต้อนรับ! กรุณาคุยรายละเอียดงานในช่องนี้ เช่น เวลานัด เริ่มงาน ฯลฯ');

      const admin = await client.users.fetch(process.env.ADMIN_USER_ID);
      await admin.send({
        content: `📩 งาน ${orderId} มีคนรับแล้ว: <@${interaction.user.id}>`,
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`confirm_${orderId}`).setLabel('✅ ยืนยันการชำระเงิน').setStyle(ButtonStyle.Success))]
      });

      const user = await client.users.fetch(clientId);
      await user.send({
        content: `📌 งาน ${orderId} มีผู้รับแล้ว: <@${interaction.user.id}>\nกรุณาแนบหลักฐานเพื่อดำเนินการต่อ`
        // ไม่มี components ปุ่มยกเลิกงานอีกต่อไป
      });

      return interaction.editReply({ content: `✅ รับงาน ${orderId} แล้ว`, ephemeral: true });
    }

    if (action === 'confirm') {
      const msg = orderMessages.get(orderId);
      if (msg) {
        const embed = msg.embeds[0];
        embed.data.fields = embed.data.fields.map(f =>
          f.name === 'สถานะ' ? { name: 'สถานะ', value: '🟢 แอดมินยืนยันการชำระเงินแล้ว' } : f);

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
      return interaction.reply({ content: '✅ ยืนยันการชำระเงินแล้ว', ephemeral: true });
    }

    if (action === 'done') {
      if (activeOrders.get(orderId) !== interaction.user.id) {
        return interaction.reply({ content: '❌ คุณไม่ใช่ผู้รับงานนี้ จึงไม่สามารถกดเสร็จสิ้นงานได้', ephemeral: true });
      }
      const thread = threadRefs.get(orderId);
      const message = orderMessages.get(orderId);
      const clientId = message?.embeds?.[0]?.footer?.text;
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
        }
      }
      if (thread) await thread.delete();
      if (message) {
        const embed = message.embeds[0];
        embed.data.fields = embed.data.fields.map(f => f.name === 'สถานะ' ? { name: 'สถานะ', value: '✅ งานนี้เสร็จสิ้นแล้ว' } : f);
        await message.edit({ embeds: [embed] });
      }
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
          if (msg) embeds.push(msg.embeds[0]);
        }
      }
      if (embeds.length === 0) {
        return interaction.reply({ content: '📭 คุณยังไม่มีงานที่รับไว้', ephemeral: true });
      }

      await interaction.reply({ embeds, ephemeral: true });
      return;
    }

    if (interaction.customId === 'check_available') {
      if (!interaction.member.roles.cache.has(process.env.WORKER_ROLE_ID)) {
        return interaction.reply({ content: '❌ เฉพาะผู้รับจ้างที่ได้รับอนุมัติเท่านั้นจึงจะสามารถดูงานที่ยังไม่มีคนรับได้', ephemeral: true });
      }
      if (orderMessages.size === 0) {
        return interaction.reply({ content: '📭 ยังไม่มีคำสั่งงานใด ๆ ในระบบตอนนี้', ephemeral: true });
      }
      const embeds = [];
      for (const [id, msg] of orderMessages) {
        const embed = msg.embeds[0];
        if (embed?.fields?.some(f => f.name === 'สถานะ' && f.value.includes('🔴'))) {
          embeds.push(embed);
        }
      }
      if (embeds.length === 0) return interaction.reply({ content: '📭 ไม่มีงานที่ยังไม่มีคนรับในตอนนี้', ephemeral: true });
      return interaction.reply({ embeds, ephemeral: true });
    }

    // เพิ่ม handler สำหรับปุ่มเช็คสถานะงานของฉัน (ลูกค้า)
    if (interaction.customId === 'check_orders') {
      // หา order ทั้งหมดที่ user นี้เป็นเจ้าของ (footer.text === interaction.user.id)
      const myOrders = [];
      const finishedOrders = [];
      for (const [id, msg] of orderMessages) {
        const embed = msg.embeds[0];
        if (embed?.footer?.text === interaction.user.id) {
          // แยกงานที่เสร็จแล้ว
          if (embed?.fields?.some(f => f.name === 'สถานะ' && f.value.includes('✅ งานนี้เสร็จสิ้นแล้ว'))) {
            finishedOrders.push({ id, embed });
          } else {
            myOrders.push(embed);
          }
        }
      }

      // ถ้าไม่มีงานใดเลย
      if (myOrders.length === 0 && finishedOrders.length === 0) {
        return interaction.reply({ content: '📭 คุณไม่มีงานที่สั่งไว้ในขณะนี้', ephemeral: true });
      }

      // ตอบกลับงานที่ยังไม่เสร็จและงานที่เสร็จแล้ว
      const embeds = [...myOrders, ...finishedOrders.map(o => o.embed)];
      await interaction.reply({ embeds, ephemeral: true });

      // ตั้ง timer ลบงานที่เสร็จแล้วออกจาก orderMessages หลัง 24 ชม.
      for (const { id, embed } of finishedOrders) {
        if (!orderTimers.has(id)) {
          const timeout = setTimeout(() => {
            orderMessages.delete(id);
            orderTimers.delete(id);
          }, 24 * 60 * 60 * 1000); // 24 ชั่วโมง
          orderTimers.set(id, timeout);
        }
      }
      return;
    }
  }

  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'worker_apply_modal') {
      const name = interaction.fields.getTextInputValue('name');
      const skill = interaction.fields.getTextInputValue('skill');
      const time = interaction.fields.getTextInputValue('free_time');

      const embed = new EmbedBuilder()
        .setTitle('🧑‍💼 ใบสมัครผู้รับจ้าง')
        .addFields(
          { name: 'ชื่อเล่น', value: name },
          { name: 'ความถนัด', value: skill },
          { name: 'เวลาว่าง', value: time },
          { name: 'Discord', value: `<@${interaction.user.id}>` }
        ).setColor(0x3366ff);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`approve_${interaction.user.id}`).setLabel('✅ อนุมัติผู้สมัคร').setStyle(ButtonStyle.Success)
      );

      const admin = await client.users.fetch(process.env.ADMIN_USER_ID);
      await admin.send({ embeds: [embed], components: [row] });
      await interaction.reply({ content: '✅ ส่งใบสมัครแล้ว โปรดรอการตรวจสอบจากแอดมิน', ephemeral: true });
    }

    if (interaction.customId === 'job_modal') {
      const jobType = interaction.fields.getTextInputValue('job_type');
      const jobDetail = interaction.fields.getTextInputValue('job_detail');
      const orderId = `#${String(++orderCounter).padStart(3, '0')}`;
      saveOrderCounter(orderCounter);

      const embed = new EmbedBuilder()
        .setTitle(`📦 งาน ${orderId}`)
        .addFields(
          { name: 'ประเภทงาน', value: jobType },
          { name: 'รายละเอียด', value: jobDetail },
          { name: 'สถานะ', value: '🔴 ยังไม่มีผู้รับงาน' }
        ).setFooter({ text: interaction.user.id }).setColor(0xFFD700);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`accept_${orderId}`).setLabel('✅ รับงานนี้').setStyle(ButtonStyle.Success)
      );

      const jobChannel = await client.channels.fetch(process.env.JOB_CHANNEL_ID);
      const msg = await jobChannel.send({ embeds: [embed], components: [row] });
      orderMessages.set(orderId, msg);
      saveOrderMessages(); // เพิ่มบันทึกลงไฟล์หลังสร้าง order ใหม่
      interaction.reply({ content: `✅ ระบบได้รับคำสั่งงาน ${orderId} แล้ว กรุณารอมีผู้รับงาน`, ephemeral: true });

      await interaction.user.send({
        content: `📦 งาน ${orderId} ของคุณถูกสร้างแล้ว รอมีผู้รับงานมารับคำสั่งนี้` +
          `
คุณสามารถกดยกเลิกได้หากยังไม่มีใครรับ โดยกดปุ่มด้านล่าง`,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`cancel_${orderId}`).setLabel('❌ ยกเลิกงาน').setStyle(ButtonStyle.Danger)
          )
        ]
      });

      const timeout = setTimeout(async () => {
        if (!activeOrders.has(orderId)) {
          await msg.delete().catch(() => null);
          const user = await client.users.fetch(interaction.user.id);
          await user.send(`❌ งาน ${orderId} ไม่มีคนรับภายใน 6 ชั่วโมง`);
          orderMessages.delete(orderId);
          saveOrderMessages(); // ลบออกจากไฟล์เมื่อหมดอายุ
        }
      }, 6 * 60 * 60 * 1000);
      orderTimers.set(orderId, timeout);
    }
  }
});

client.login(process.env.BOT_TOKEN);

import express from 'express';

const app = express();
app.get('/', (req, res) => res.send('Bot is alive!'));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 Express server listening on port ${PORT}`));
