import express from 'express';
import http from 'http';
import { Server } from 'socket.io';
import cors from 'cors';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: [
      process.env.FRONTEND_URL || "http://localhost:3000",
      "https://polling-frontend-ruby.vercel.app",
    ],
    methods: ["GET", "POST"],
  },
});

app.use(cors());
app.use(express.json());

// In-memory storage
const rooms = new Map();
const polls = new Map();
const students = new Map();

// Default room for the polling system
const defaultRoom = 'classroom';

// Initialize default room
rooms.set(defaultRoom, {
  id: defaultRoom,
  teacher: null,
  students: new Map(),
  activePoll: null,
  pollHistory: []
});

io.on('connection', (socket) => {
  console.log('✅ User connected:', socket.id);

  // Join default room immediately for all connections
  socket.join(defaultRoom);

  // Teacher joins
  socket.on('teacher-join', () => {
    try {
      const room = rooms.get(defaultRoom);
      room.teacher = socket.id;
      rooms.set(defaultRoom, room);
      
      socket.role = 'teacher';
      socket.room = defaultRoom;
      
      socket.emit('joined', { 
        role: 'teacher', 
        room: defaultRoom,
        message: 'Teacher joined successfully'
      });
      
      // Send current active poll to teacher (if any)
      const activePoll = Array.from(polls.values()).find(poll => poll.active);
      if (activePoll) {
        console.log('📊 Sending active poll to teacher:', activePoll.id);
        socket.emit('new-poll', {
          id: activePoll.id,
          question: activePoll.question,
          options: activePoll.options,
          timeLimit: activePoll.timeLimit
        });
      }
      
      // Send current students list to teacher
      const currentStudents = Array.from(students.values());
      socket.emit('students-list', currentStudents);
      
      console.log('👨‍🏫 Teacher joined:', socket.id);
    } catch (error) {
      console.error('Error in teacher-join:', error);
      socket.emit('error', { message: 'Failed to join as teacher' });
    }
  });

  // Student joins
  socket.on('student-join', (data) => {
    try {
      const { name } = data;
      if (!name || name.trim() === '') {
        socket.emit('error', { message: 'Name is required' });
        return;
      }

      const studentName = name.trim();
      const student = {
        id: socket.id,
        name: studentName,
        room: defaultRoom,
        joinedAt: new Date(),
        active: true,
        lastActivity: new Date()
      };
      
      students.set(socket.id, student);
      socket.role = 'student';
      socket.studentName = studentName;
      socket.room = defaultRoom;
      
      // Add student to room
      const room = rooms.get(defaultRoom);
      room.students.set(socket.id, student);
      rooms.set(defaultRoom, room);
      
      socket.emit('joined', { 
        role: 'student', 
        room: defaultRoom, 
        student: student,
        message: 'Student joined successfully'
      });
      
      // Send current active poll to student (if any)
      const activePoll = Array.from(polls.values()).find(poll => poll.active);
      if (activePoll) {
        console.log('📊 Sending active poll to student:', studentName, activePoll.id);
        socket.emit('new-poll', {
          id: activePoll.id,
          question: activePoll.question,
          options: activePoll.options,
          timeLimit: activePoll.timeLimit
        });
        
        // Also send current time left
        const timeLeft = Math.max(0, activePoll.timeLimit - Math.floor((Date.now() - activePoll.createdAt) / 1000));
        socket.emit('time-update', { timeLeft });
      }
      
      // Notify teacher and other students about new student
      io.to(defaultRoom).emit('student-joined', student);
      
      // Update teacher with new students list
      const currentStudents = Array.from(students.values());
      io.to(defaultRoom).emit('students-list', currentStudents);
      
      console.log('👨‍🎓 Student joined:', studentName, socket.id);
    } catch (error) {
      console.error('Error in student-join:', error);
      socket.emit('error', { message: 'Failed to join as student' });
    }
  });

  // Create new poll
  socket.on('create-poll', (data) => {
    try {
      if (socket.role !== 'teacher') {
        socket.emit('error', { message: 'Only teachers can create polls' });
        return;
      }
      
      if (!data.question || !data.options) {
        socket.emit('error', { message: 'Question and options are required' });
        return;
      }

      // Validate options
      const validOptions = data.options.filter(opt => opt && opt.trim() !== '');
      if (validOptions.length < 2) {
        socket.emit('error', { message: 'At least 2 options are required' });
        return;
      }

      const pollId = Date.now().toString();
      const poll = {
        id: pollId,
        question: data.question.trim(),
        options: validOptions,
        timeLimit: data.timeLimit || 60,
        createdAt: Date.now(),
        active: true,
        responses: new Map(),
        results: {},
        timer: null
      };
      
      // Initialize results
      validOptions.forEach(option => {
        poll.results[option] = 0;
      });
      
      polls.set(pollId, poll);
      
      // Set active poll in room
      const room = rooms.get(defaultRoom);
      room.activePoll = pollId;
      rooms.set(defaultRoom, room);
      
      console.log('📝 New poll created:', poll.question);
      
      // Send poll to all students in the room
      io.to(defaultRoom).emit('new-poll', {
        id: poll.id,
        question: poll.question,
        options: poll.options,
        timeLimit: poll.timeLimit
      });
      
      // Start timer
      let timeLeft = poll.timeLimit;
      console.log('⏰ Starting timer for', timeLeft, 'seconds');
      
      const timer = setInterval(() => {
        timeLeft--;
        
        // Send time update to all clients
        io.to(defaultRoom).emit('time-update', { 
          timeLeft,
          pollId: poll.id
        });
        
        if (timeLeft <= 0) {
          clearInterval(timer);
          poll.active = false;
          poll.timer = null;
          
          console.log('⏰ Poll ended:', poll.id);
          
          io.to(defaultRoom).emit('poll-ended', {
            pollId: poll.id,
            results: poll.results,
            totalResponses: poll.responses.size
          });
          
          // Add to history
          const room = rooms.get(defaultRoom);
          room.pollHistory.push({
            id: poll.id,
            question: poll.question,
            options: poll.options,
            results: poll.results,
            totalResponses: poll.responses.size,
            createdAt: new Date(poll.createdAt)
          });
          rooms.set(defaultRoom, room);
        }
      }, 1000);
      
      poll.timer = timer;
      polls.set(pollId, poll);
      
      // Confirm to teacher
      socket.emit('poll-created', { pollId });
      
    } catch (error) {
      console.error('Error creating poll:', error);
      socket.emit('error', { message: 'Failed to create poll' });
    }
  });

  // Student submits answer
  socket.on('submit-answer', (data) => {
    try {
      console.log('📥 Received answer submission:', data);
      console.log('📥 Socket role:', socket.role);
      console.log('📥 Socket ID:', socket.id);
      
      if (socket.role !== 'student') {
        console.log('❌ Not a student, rejecting submission');
        socket.emit('error', { message: 'Only students can submit answers' });
        return;
      }
      
      const { pollId, answer } = data;
      console.log('📥 Looking for poll:', pollId);
      console.log('📥 Available polls:', Array.from(polls.keys()));
      const poll = polls.get(pollId);
      
      if (!poll) {
        console.log('❌ Poll not found:', pollId);
        socket.emit('error', { message: 'Poll not found' });
        return;
      }
      
      console.log('✅ Found poll:', poll.question);
      
      if (!poll.active) {
        socket.emit('error', { message: 'Poll is no longer active' });
        return;
      }
      
      if (!poll.options.includes(answer)) {
        socket.emit('error', { message: 'Invalid answer option' });
        return;
      }
      
      // Check if student already submitted
      if (poll.responses.has(socket.id)) {
        socket.emit('error', { message: 'You have already submitted an answer' });
        return;
      }
      
      // Record response
      const student = students.get(socket.id);
      poll.responses.set(socket.id, {
        studentId: socket.id,
        studentName: student?.name || 'Unknown',
        answer: answer,
        submittedAt: new Date()
      });
      
      // Update results
      poll.results[answer] = (poll.results[answer] || 0) + 1;
      
      console.log('📥 Answer submitted:', student?.name, '-', answer);
      
      // Send updated results to all clients
      io.to(defaultRoom).emit('results-update', {
        pollId: poll.id,
        results: poll.results,
        totalResponses: poll.responses.size
      });
      
      // Confirm to student
      socket.emit('answer-received', { 
        pollId: poll.id,
        answer: answer 
      });
      
    } catch (error) {
      console.error('Error submitting answer:', error);
      socket.emit('error', { message: 'Failed to submit answer' });
    }
  });

  // Kick student
  socket.on('kick-student', (data) => {
    try {
      if (socket.role !== 'teacher') {
        socket.emit('error', { message: 'Only teachers can kick students' });
        return;
      }
      
      const { studentId } = data;
      const student = students.get(studentId);
      
      if (student) {
        console.log('🚫 Kicking student:', student.name);
        
        // Notify student
        io.to(studentId).emit('kicked', { 
          message: 'You have been removed by the teacher' 
        });
        
        // Remove student from records
        students.delete(studentId);
        
        const room = rooms.get(defaultRoom);
        room.students.delete(studentId);
        rooms.set(defaultRoom, room);
        
        // Remove student's responses from active polls
        polls.forEach(poll => {
          if (poll.responses.has(studentId)) {
            const response = poll.responses.get(studentId);
            poll.results[response.answer] = Math.max(0, poll.results[response.answer] - 1);
            poll.responses.delete(studentId);
          }
        });
        
        // Update students list for all clients
        const currentStudents = Array.from(students.values());
        io.to(defaultRoom).emit('students-list', currentStudents);
        io.to(defaultRoom).emit('student-left', studentId);
        
        // Disconnect student socket
        const studentSocket = io.sockets.sockets.get(studentId);
        if (studentSocket) {
          studentSocket.disconnect(true);
        }
      }
    } catch (error) {
      console.error('Error kicking student:', error);
      socket.emit('error', { message: 'Failed to kick student' });
    }
  });

  // End poll manually
  socket.on('end-poll', (data) => {
    try {
      if (socket.role !== 'teacher') {
        socket.emit('error', { message: 'Only teachers can end polls' });
        return;
      }
      
      const { pollId } = data;
      const poll = polls.get(pollId);
      
      if (poll && poll.active) {
        console.log('⏹️ Ending poll manually:', pollId);
        
        if (poll.timer) {
          clearInterval(poll.timer);
        }
        
        poll.active = false;
        poll.timer = null;
        
        io.to(defaultRoom).emit('poll-ended', {
          pollId: poll.id,
          results: poll.results,
          totalResponses: poll.responses.size
        });
        
        // Add to history
        const room = rooms.get(defaultRoom);
        room.pollHistory.push({
          id: poll.id,
          question: poll.question,
          options: poll.options,
          results: poll.results,
          totalResponses: poll.responses.size,
          createdAt: new Date(poll.createdAt)
        });
        rooms.set(defaultRoom, room);
        
        // Clear active poll
        room.activePoll = null;
        rooms.set(defaultRoom, room);
      }
    } catch (error) {
      console.error('Error ending poll:', error);
      socket.emit('error', { message: 'Failed to end poll' });
    }
  });

  // Get current poll
  socket.on('get-current-poll', () => {
    try {
      const activePoll = Array.from(polls.values()).find(poll => poll.active);
      if (activePoll) {
        const timeLeft = Math.max(0, activePoll.timeLimit - Math.floor((Date.now() - activePoll.createdAt) / 1000));
        
        socket.emit('new-poll', {
          id: activePoll.id,
          question: activePoll.question,
          options: activePoll.options,
          timeLimit: activePoll.timeLimit
        });
        
        socket.emit('time-update', { 
          timeLeft,
          pollId: activePoll.id 
        });
      }
    } catch (error) {
      console.error('Error getting current poll:', error);
    }
  });

  // Get poll history
  socket.on('get-poll-history', () => {
    try {
      if (socket.role !== 'teacher') {
        socket.emit('error', { message: 'Only teachers can view history' });
        return;
      }
      
      const room = rooms.get(defaultRoom);
      socket.emit('poll-history', room.pollHistory);
    } catch (error) {
      console.error('Error getting poll history:', error);
      socket.emit('error', { message: 'Failed to get poll history' });
    }
  });

  // Handle disconnect
  socket.on('disconnect', (reason) => {
    console.log('❌ User disconnected:', socket.id, reason);
    
    if (socket.role === 'student') {
      const student = students.get(socket.id);
      if (student) {
        students.delete(socket.id);
        
        const room = rooms.get(defaultRoom);
        room.students.delete(socket.id);
        rooms.set(defaultRoom, room);
        
        io.to(defaultRoom).emit('student-left', socket.id);
        
        // Update students list
        const currentStudents = Array.from(students.values());
        io.to(defaultRoom).emit('students-list', currentStudents);
      }
    } else if (socket.role === 'teacher') {
      const room = rooms.get(defaultRoom);
      room.teacher = null;
      rooms.set(defaultRoom, room);
    }
  });

  // Error handling
  socket.on('error', (error) => {
    console.error('Socket error:', error);
  });
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    timestamp: new Date().toISOString(),
    connections: io.engine.clientsCount,
    rooms: Array.from(rooms.keys()),
    students: Array.from(students.values()).length,
    activePolls: Array.from(polls.values()).filter(poll => poll.active).length
  });
});

// Get server stats
app.get('/stats', (req, res) => {
  const room = rooms.get(defaultRoom);
  res.json({
    room: defaultRoom,
    teacher: room.teacher,
    students: Array.from(room.students.values()),
    activePoll: room.activePoll,
    pollHistory: room.pollHistory.length,
    totalPolls: polls.size
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`🌐 Frontend URL: ${process.env.FRONTEND_URL || 'http://localhost:3000'}`);
  console.log(`💡 Health check: http://localhost:${PORT}/health`);
  console.log(`📊 Stats: http://localhost:${PORT}/stats`);
});