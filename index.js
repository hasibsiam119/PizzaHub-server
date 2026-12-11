import express from 'express';
import cors from 'cors';
import 'dotenv/config'
import { MongoClient } from 'mongodb';

const app = express();
const PORT = process.env.PORT || 8000;
app.use(cors());
app.use(express.json());

const client = new MongoClient(process.env.BETTER_AUTH_DB_URL);
export async function connectToMongoDB() {
    try {
        await client.connect();
        console.log("You successfully connected to MongoDB!");
        return client;
    } catch (err) {
        console.dir(err);
    }
}

const connectedClient = await connectToMongoDB()
const db = connectedClient.db("pizzahub");
const menu = db.collection("menu")



app.get('/', (req, res) => {
    res.send('Hello World!');
});

//menu

app.get('/menu', async (req, res) => {
    const { search, category, location } = req.query;

    const query = {
        status: "approved",
        isActive: true
    };

    if (search) {
        query.name = { $regex: search, $options: "i" };
    }

    if (category) {
        query.category = category;
    }

    if (location) {
        query.location = location;
    }

    const result = await menu.find(query).toArray();

    res.send(result);
});













app.listen(PORT, () => {
    console.log(`Example app listening on port ${PORT}`);
});