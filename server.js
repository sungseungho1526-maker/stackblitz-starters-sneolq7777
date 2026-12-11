const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const readline = require('readline');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// 정적 파일 경로 설정
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

const rooms = {};
let players = {};

let adminConfig = {
    speedMultiplier: 1.0,
    bulletRangeBonus: 0
};

const ADMIN_USER_ID = "admin"; 

const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout
});

console.log("==================================================");
console.log("🛠️ 게임 서버 관리자 콘솔이 활성화되었습니다.");
console.log(`🔒 관리자 인증 ID: [ ${ADMIN_USER_ID} ] 전용`);
console.log("사용 가능한 명령어: speed [배율], range [수치]");
console.log("==================================================");

rl.on('line', (line) => {
    const args = line.trim().split(' ');
    const command = args[0];

    if (command === 'speed') {
        let val = parseFloat(args[1]);
        if (!isNaN(val)) {
            adminConfig.speedMultiplier = val;
            console.log(`✅ [관리자 전용] 속도 배율이 ${val}배로 설정되었습니다.`);
            io.emit('updateAdminConfig', adminConfig);
        } else {
            console.log("⚠️ 올바른 숫자를 입력해주세요. (예: speed 1.5)");
        }
    } else if (command === 'range') {
        let val = parseFloat(args[1]);
        if (!isNaN(val)) {
            adminConfig.bulletRangeBonus = val;
            console.log(`✅ [관리자 전용] 탄알 범위 보너스가 ${val}로 설정되었습니다.`);
            io.emit('updateAdminConfig', adminConfig);
        } else {
            console.log("⚠️ 올바른 숫자를 입력해주세요. (예: range 50)");
        }
    } else {
        console.log("❓ 알 수 없는 명령어입니다.");
    }
});

io.on('connection', (socket) => {
    console.log(`✨ 유저 접속 성공: ${socket.id}`);

    players[socket.id] = { 
        x: 240, 
        y: 500, 
        hp: 100,
        selectedShip: 0, 
        room: 'default',
        userId: '게스트',
        isAdmin: false
    };

    socket.emit('updateAdminConfig', adminConfig);

    socket.on('setSoloMode', () => {
        leaveAllRooms(socket);
        socket.join('default');
        players[socket.id].room = 'default';
        players[socket.id].userId = '게스트';
        socket.data.room = 'default';
        socket.data.userId = '게스트';

        if (!rooms['default']) {
            rooms['default'] = { players: [], enemies: [], boss: null };
        }
    });

    socket.on('joinRoom', (data) => {
        const roomCode = data.roomCode || data.room || data;
        const maxPlayers = data.maxPlayers || 6;
        const userId = data.userId || '익명의 유저';

        if (!roomCode) return;

        const isAdminUser = (userId === ADMIN_USER_ID);
        const roomClients = io.sockets.adapter.rooms.get(roomCode.toString());
        const currentCount = roomClients ? roomClients.size : 0;

        if (currentCount >= maxPlayers) {
            socket.emit('roomFull');
            return;
        }

        leaveAllRooms(socket);
        socket.join(roomCode.toString());
        players[socket.id].room = roomCode.toString();
        players[socket.id].userId = userId;
        players[socket.id].isAdmin = isAdminUser;

        socket.data.room = roomCode.toString();
        socket.data.userId = userId;

        if (!rooms[roomCode]) {
            rooms[roomCode] = { players: [], enemies: [], boss: null };
        }

        rooms[roomCode].players = rooms[roomCode].players.filter(p => p.id !== socket.id);
        rooms[roomCode].players.push({
            id: socket.id,
            name: userId,
            x: players[socket.id].x,
            y: players[socket.id].y,
            hp: players[socket.id].hp,
            isAdmin: isAdminUser
        });

        socket.emit('roomJoined', { id: socket.id, roomCode: roomCode, isAdmin: isAdminUser });
        if (isAdminUser) {
            socket.emit('chatMessage', { id: '시스템', message: '👑 관리자 권한이 인증되었습니다.' });
        }

        io.to(roomCode).emit('chatMessage', {
            id: '시스템',
            message: `${userId}님이 입장하셨습니다.`
        });

        broadcastRoomState(roomCode);
    });

    socket.on('playerMovement', (data) => {
        const room = data.room || players[socket.id]?.room || socket.data.room || 'default';
        if (players[socket.id]) {
            players[socket.id].x = data.x;
            players[socket.id].y = data.y;
            if (data.hp !== undefined) players[socket.id].hp = data.hp;
            if (data.selectedShip !== undefined) players[socket.id].selectedShip = data.selectedShip;
        }

        if (rooms[room]) {
            let p = rooms[room].players.find(x => x.id === socket.id);
            if (p) {
                p.x = data.x;
                p.y = data.y;
                if (data.hp !== undefined) p.hp = data.hp;
            }
        }

        socket.to(room).emit('playerMoved', {
            id: socket.id,
            x: data.x,
            y: data.y,
            hp: players[socket.id]?.hp,
            selectedShip: data.selectedShip
        });
    });

    socket.on('chatMessage', (data) => {
        const room = players[socket.id]?.room || socket.data.room || 'default';
        const senderName = data.id || data.sender || players[socket.id]?.userId || socket.data.userId || '익명';

        io.to(room).emit('chatMessage', {
            id: senderName,
            sender: senderName,
            message: data.message
        });
    });

    socket.on('disconnect', () => {
        const currentRoom = players[socket.id] ? players[socket.id].room : socket.data.room;
        const userName = players[socket.id]?.userId || socket.data.userId || '유저';

        delete players[socket.id];

        if (currentRoom && rooms[currentRoom]) {
            rooms[currentRoom].players = rooms[currentRoom].players.filter(client => client.id !== socket.id);
            if (rooms[currentRoom].players.length === 0) {
                delete rooms[currentRoom];
            } else {
                socket.to(currentRoom).emit('disconnectPlayer', socket.id);
                io.to(currentRoom).emit('chatMessage', {
                    id: '시스템',
                    message: `${userName}님이 퇴장하셨습니다.`
                });
                broadcastRoomState(currentRoom);
            }
        } else if (currentRoom) {
            socket.to(currentRoom).emit('disconnectPlayer', socket.id);
        }
    });
});

function broadcastRoomState(roomCode) {
    if (!rooms[roomCode]) return;
    const playerList = rooms[roomCode].players.map(p => ({ 
        id: p.id, name: p.name, x: p.x, y: p.y, hp: p.hp, isAdmin: p.isAdmin 
    }));
    io.to(roomCode).emit('room_update', { type: 'room_update', players: playerList });
}

function leaveAllRooms(socket) {
    for (const room of socket.rooms) {
        if (room !== socket.id) {
            socket.leave(room);
            socket.to(room).emit('disconnectPlayer', socket.id);
            if (rooms[room]) {
                rooms[room].players = rooms[room].players.filter(p => p.id !== socket.id);
                if (rooms[room].players.length === 0) delete rooms[room];
            }
        }
    }
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 서버 실행 중: http://localhost:${PORT}`);
});
