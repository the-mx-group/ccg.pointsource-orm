var FIELD_TYPES = require('./ormConstants').FIELD_TYPES,
    util = require('util'),
    _ = require('lodash'),
    Q = require('q'),
    async = require('async');

/**
 * Base class
 * @constructor
 */
function Attribute(desc){

    var self = this;
    _.forEach(desc, function(value, key){
        self[key] = value;
    });

    this.buildChildren = function(children){
        return buildAttributes(children);
    }
}


Attribute.prototype.accept = function(visitor , stopAtLevel, currentLevel){
    var self = this;
    currentLevel = currentLevel || 1;
    stopAtLevel = stopAtLevel || -1;
    if (stopAtLevel > -1 && currentLevel > stopAtLevel)
    {

        return;
    }

    var startVisitor = function(){
        if (_.isFunction(visitor.begin))
        {
            visitor.begin(self);
        }
    }

    var stopVisitor = function(){
        if (_.isFunction(visitor.end))
        {
            visitor.end(self);
        }
    }

    var deferred = Q.defer();
    var outerDeferred = Q.defer();

    startVisitor();

    Q.when(visitor.visit(self), function(keepItGoing){
        if (!_.isNil(keepItGoing) && !keepItGoing)
        {
            return deferred.resolve(false);
        }
        var children = self.getChildren();
        if (!children)
        {
            return deferred.resolve();
        }
        async.forEachOfSeries(children, function(item, index, callback){
            Q.when(item.accept(visitor, stopAtLevel, currentLevel+1), function(keepGoing){
                if (_.isNil(keepGoing) || keepGoing)
                {
                    return callback();
                }
                callback('Stop');
            }, function(err){
                callback(err);
            });
        }, function(err) {
            if (err)
            {
                if (err === 'Stop')
                {
                    return deferred.resolve(false);
                }
                return deferred.reject(err);
            }
            deferred.resolve();
        });
    }, function(err){
        deferred.reject(err);
    });

    deferred.promise.then(function(value){
        outerDeferred.resolve(value);
    }, function(err){
        outerDeferred.reject(err);
    }).finally(function(){
        stopVisitor();
    })
    return outerDeferred.promise;
}

Attribute.prototype.getChildren = function(){
    return null;
}

/**
 * String attribute
 * @constructor
 */
function StringAttribute(desc){
    Attribute.call(this, desc);
}

function ObjectAttribute(desc){
    Attribute.call(this, desc);
    this.properties = this.buildChildren(desc.properties);
}

ObjectAttribute.prototype.getChildren = function(){
    return this.properties;
}

function NumberAttribute(desc){
    Attribute.call(this, desc);
}

function BooleanAttribute(desc){
    Attribute.call(this, desc);
}

function ArrayAttribute(desc){
    Attribute.call(this, desc);
    this.items = this.buildChildren(this.items);
}

ArrayAttribute.prototype.getChildren = function(){
    return this.items;
}

util.inherits(StringAttribute, Attribute);
util.inherits(ObjectAttribute, Attribute);
util.inherits(NumberAttribute, Attribute);
util.inherits(BooleanAttribute, Attribute);
util.inherits(ArrayAttribute, Attribute);

function createAttribute(attributeDescription){

    var type = attributeDescription.type;
    var attribute = null;
    if (type === FIELD_TYPES.STRING)
    {
        attribute = new StringAttribute(attributeDescription);
    }
    else if (type === FIELD_TYPES.ARRAY)
    {
        attribute = new ArrayAttribute(attributeDescription);
    }
    else if (type === FIELD_TYPES.BOOLEAN)
    {
        attribute = new BooleanAttribute(attributeDescription);
    }
    else if (type === FIELD_TYPES.NUMBER)
    {
        attribute = new NumberAttribute(attributeDescription);
    }
    else if (type === FIELD_TYPES.OBJECT)
    {
        attribute = new ObjectAttribute(attributeDescription);
    }
    // Should we throw??
    //if (!attribute) {
    //    throw util.format('Unknown attribute type: %s', type);
    //}
    return attribute;
}

function processAttribute(desc, fieldPath, parentPath){
    var attribute = createAttribute(desc);
    if (attribute) {
        attribute.fieldPath = fieldPath;

        //var relationship = attribute.relationship;
        //if (relationship && relationship.inherits) {
        //    self.inherits = {
        //        schema: relationship.target,
        //        join: {
        //            base: relationship.foreignKey,
        //            subclass: attribute.fieldPath
        //        }
        //    }
        //}
    }
    return attribute;
}

function buildAttributes(schema){
    var attributeList = [];
    _.forEach(schema, function (desc, fieldPath) {
        if (!desc.fieldPath) {
            desc.fieldPath = fieldPath;
        }
        var attribute = createAttribute(desc);
        if (!attribute)
        {
            console.log(util.format('Unknown attribute type: %s, path: %s, model: %s', desc.type, fieldPath));
            return true;
        }
        if (attribute)
        {
            attributeList.push(attribute);
        }
    });

    return attributeList;
}

module.exports = {
    buildAttributes : buildAttributes
}